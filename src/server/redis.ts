import type { UIMessage, UIMessageChunk } from 'ai';
import type { ContinuationState } from './human-tools.js';
import { encodeChunk, memoryRunHub, type LiveRun, type RunHub } from './hub.js';
import { firstTexts, ThreadConflictError, threadTitle, type StoredThread, type ThreadStore, type ThreadSummary } from './thread-store.js';

/**
 * The Redis commands nitrolus uses. `ioredisPort` and `nodeRedisPort` make
 * one from those clients; `memoryRedisPort` is one in memory, for tests.
 */
export interface RedisPort {
  get(key: string): Promise<string | null>;
  /** True when it was set (with `nx`, only if the key didn't exist). */
  set(key: string, value: string, options?: { nx?: boolean; px?: number }): Promise<boolean>;
  del(key: string): Promise<void>;
  rpush(key: string, values: string[]): Promise<void>;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
  pexpire(key: string, ms: number): Promise<void>;
  publish(channel: string, message: string): Promise<void>;
  /** Listens on a channel; resolves once subscribed, with the unsubscribe. */
  subscribe(channel: string, listener: (message: string) => void): Promise<() => Promise<void>>;
  eval(script: string, keys: string[], args: string[]): Promise<unknown>;
}

/** An ioredis client as a `RedisPort`. Subscriptions use `subscriber`
 * (default: a duplicate), since a subscribed connection can't run commands. */
export function ioredisPort(client: any, subscriber: any = client.duplicate()): RedisPort {
  const listeners = new Map<string, Set<(message: string) => void>>();
  subscriber.on('message', (channel: string, message: string) => listeners.get(channel)?.forEach((listener) => listener(message)));
  return {
    get: (key) => client.get(key),
    set: async (key, value, { nx, px } = {}) =>
      (await client.set(key, value, ...(px ? ['PX', px] : []), ...(nx ? ['NX'] : []))) === 'OK',
    del: async (key) => void (await client.del(key)),
    rpush: async (key, values) => void (values.length && (await client.rpush(key, ...values))),
    lrange: (key, start, stop) => client.lrange(key, start, stop),
    pexpire: async (key, ms) => void (await client.pexpire(key, ms)),
    publish: async (channel, message) => void (await client.publish(channel, message)),
    eval: (script, keys, args) => client.eval(script, keys.length, ...keys, ...args),
    async subscribe(channel, listener) {
      if (!listeners.has(channel)) {
        listeners.set(channel, new Set());
        await subscriber.subscribe(channel);
      }
      listeners.get(channel)!.add(listener);
      return async () => {
        const set = listeners.get(channel);
        set?.delete(listener);
        if (set && !set.size) {
          listeners.delete(channel);
          await subscriber.unsubscribe(channel);
        }
      };
    },
  };
}

/** A node-redis (v4+) client as a `RedisPort`. `subscriber` must be a
 * connected duplicate: `const sub = client.duplicate(); await sub.connect()`. */
export function nodeRedisPort(client: any, subscriber: any): RedisPort {
  return {
    get: (key) => client.get(key),
    set: async (key, value, { nx, px } = {}) =>
      (await client.set(key, value, { ...(nx && { NX: true }), ...(px && { PX: px }) })) === 'OK',
    del: async (key) => void (await client.del(key)),
    rpush: async (key, values) => void (values.length && (await client.rPush(key, values))),
    lrange: (key, start, stop) => client.lRange(key, start, stop),
    pexpire: async (key, ms) => void (await client.pExpire(key, ms)),
    publish: async (channel, message) => void (await client.publish(channel, message)),
    eval: (script, keys, args) => client.eval(script, { keys, arguments: args }),
    async subscribe(channel, listener) {
      await subscriber.subscribe(channel, listener);
      return async () => void (await subscriber.unsubscribe(channel, listener));
    },
  };
}

const SAVE_THREAD = `
local v = tonumber(redis.call('GET', KEYS[1]) or '0')
local owner = redis.call('HGET', KEYS[2], 'ownerId')
if owner and owner ~= ARGV[2] then return -2 end
if ARGV[1] ~= '' and v ~= tonumber(ARGV[1]) then return -1 end
redis.call('SET', KEYS[1], v + 1)
redis.call('HSET', KEYS[2], 'ownerId', ARGV[2], 'body', ARGV[3])
if ARGV[4] == '' then redis.call('DEL', KEYS[3]) else redis.call('SET', KEYS[3], ARGV[4]) end
if ARGV[5] ~= '' then
  redis.call('EXPIRE', KEYS[1], ARGV[5]) redis.call('EXPIRE', KEYS[2], ARGV[5])
  if ARGV[4] ~= '' then redis.call('EXPIRE', KEYS[3], ARGV[5]) end
end
redis.call('HSET', KEYS[4], ARGV[6], ARGV[7])
if ARGV[5] ~= '' then redis.call('EXPIRE', KEYS[4], ARGV[5]) end
return v + 1`;

const TAKE_CONTINUATION = `
local owner = redis.call('HGET', KEYS[2], 'ownerId')
if owner ~= ARGV[1] then return false end
local value = redis.call('GET', KEYS[3])
redis.call('DEL', KEYS[3])
redis.call('INCR', KEYS[1])
return value`;

const DELETE_THREAD = `
local owner = redis.call('HGET', KEYS[2], 'ownerId')
if owner ~= ARGV[1] then return 0 end
redis.call('DEL', KEYS[1], KEYS[2], KEYS[3])
redis.call('HDEL', KEYS[4], ARGV[2])
return 1`;

/** An owner's index: each thread's id and summary, in turn. */
const LIST_THREADS = `
return redis.call('HGETALL', KEYS[1])`;

/** Drops index entries of expired threads, unless saved again since. */
const FORGET_THREADS = `
for i = 1, #ARGV, 2 do
  if redis.call('HGET', KEYS[1], ARGV[i]) == ARGV[i + 1] then redis.call('HDEL', KEYS[1], ARGV[i]) end
end
return 1`;

const READ_THREAD = `
return { redis.call('GET', KEYS[1]) or false, redis.call('HGET', KEYS[2], 'ownerId') or false, redis.call('HGET', KEYS[2], 'body') or false, redis.call('GET', KEYS[3]) or false }`;

export interface RedisThreadStoreOptions {
  /** Key prefix. Default `nitrolus:`. */
  prefix?: string;
  /** Threads expire this long after their last save. Default: never. */
  ttlSeconds?: number;
}

/**
 * Threads in Redis: each save checks the version atomically, so two tabs
 * can't overwrite each other, and a question's continuation is taken once.
 * Each owner has an index for `list`; a thread joins it when it's saved.
 */
export function redisThreadStore(redis: RedisPort, { prefix = 'nitrolus:', ttlSeconds }: RedisThreadStoreOptions = {}): ThreadStore {
  const keys = (id: string) => [`${prefix}thread:${id}:version`, `${prefix}thread:${id}`, `${prefix}thread:${id}:continuation`];
  const indexKey = (ownerId: string) => `${prefix}threads:${ownerId}`;
  const read = async (id: string): Promise<StoredThread | undefined> => {
    const [version, ownerId, body, continuation] = (await redis.eval(READ_THREAD, keys(id), [])) as (string | null | false)[];
    if (!body || !ownerId) return undefined;
    const { context, messages } = JSON.parse(body) as { context: string; messages: UIMessage[] };
    return { id, ownerId, context, messages, continuation: continuation ? (JSON.parse(continuation) as ContinuationState) : null, version: Number(version ?? 0) };
  };
  return {
    async get(id, ownerId) {
      const thread = await read(id);
      return thread?.ownerId === ownerId ? thread : undefined;
    },
    find: read,
    async save(thread, options) {
      const result = Number(
        await redis.eval(SAVE_THREAD, [...keys(thread.id), indexKey(thread.ownerId)], [
          options?.expectedVersion === undefined ? '' : String(options.expectedVersion),
          thread.ownerId,
          JSON.stringify({ context: thread.context, messages: thread.messages }),
          thread.continuation ? JSON.stringify(thread.continuation) : '',
          ttlSeconds ? String(ttlSeconds) : '',
          thread.id,
          JSON.stringify({ title: threadTitle(firstTexts(thread.messages)), context: thread.context, updatedAt: new Date().toISOString() }),
        ]),
      );
      if (result === -2) throw new Error('Thread belongs to another user');
      if (result === -1) throw new ThreadConflictError(thread.id);
      return { ...structuredClone(thread), version: result };
    },
    async delete(id, ownerId) {
      return Number(await redis.eval(DELETE_THREAD, [...keys(id), indexKey(ownerId)], [ownerId, id])) === 1;
    },
    async list(ownerId, { context, limit = 50 } = {}) {
      const index = ((await redis.eval(LIST_THREADS, [indexKey(ownerId)], [])) ?? []) as string[];
      const oldest = ttlSeconds ? Date.now() - ttlSeconds * 1000 : 0;
      const found: ThreadSummary[] = [];
      const expired: string[] = [];
      for (let i = 0; i < index.length; i += 2) {
        const [id, entry] = [index[i]!, index[i + 1]!];
        const saved = JSON.parse(entry) as Omit<ThreadSummary, 'id'> & { context: string };
        if (Date.parse(saved.updatedAt) < oldest) expired.push(id, entry);
        else if (context === undefined || saved.context === context) found.push({ id, title: saved.title, updatedAt: saved.updatedAt });
      }
      if (expired.length) await redis.eval(FORGET_THREADS, [indexKey(ownerId)], expired);
      return found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
    },
    async takeContinuation(id, ownerId) {
      const value = await redis.eval(TAKE_CONTINUATION, keys(id), [ownerId]);
      return typeof value === 'string' ? (JSON.parse(value) as ContinuationState) : null;
    },
  };
}

export interface RedisRunHubOptions {
  /** Key and channel prefix. Default `nitrolus:`. */
  prefix?: string;
  /** How long a run's lock lives without a heartbeat (a crashed server).
   * Default 30 s; it's refreshed every third of that. */
  lockMs?: number;
  /** How long a finished run's chunks stay for late joiners. Default 60 s. */
  keepMs?: number;
}

const encoder = new TextEncoder();
const frameBytes = (json: string) => encoder.encode(`data: ${json}\n\n`);
const DONE = '[DONE]';

/**
 * Live runs across servers: one reply at a time per thread whichever server
 * gets the message, and any server can follow it (another tab, an observer,
 * a dropped client resuming), stop it or steer it. The server running a
 * reply streams its chunks through Redis; the others read them from there.
 */
export function redisRunHub(redis: RedisPort, { prefix = 'nitrolus:', lockMs = 30_000, keepMs = 60_000 }: RedisRunHubOptions = {}): RunHub {
  const server = crypto.randomUUID();
  const local = memoryRunHub();
  const lockKey = (t: string) => `${prefix}run:${t}`;
  const chunksKey = (t: string) => `${prefix}run:${t}:chunks`;
  const streamChannel = (t: string) => `${prefix}run:${t}:stream`;
  const controlChannel = (t: string) => `${prefix}run:${t}:control`;

  /** Delivers frames (`seq\tjson`) in order, once each. */
  const reader = (write: (bytes: Uint8Array) => void, onDone: () => void) => {
    let seen = -1;
    return (frame: string) => {
      const tab = frame.indexOf('\t');
      const seq = Number(frame.slice(0, tab));
      if (seq <= seen) return;
      seen = seq;
      const json = frame.slice(tab + 1);
      if (json === DONE) onDone();
      else write(frameBytes(json));
    };
  };
  const frames = (message: string) => message.split('\n');

  async function start(threadId: string): Promise<LiveRun | undefined> {
    if (!(await redis.set(lockKey(threadId), server, { nx: true, px: lockMs }))) return undefined;
    // The memory hub answers at once.
    const run = local.start(threadId) as LiveRun | undefined;
    if (!run) {
      await redis.del(lockKey(threadId));
      return undefined;
    }
    await redis.del(chunksKey(threadId));
    let seq = 0;
    let batch: string[] = [];
    let sending = Promise.resolve();
    const flush = () => {
      if (!batch.length) return sending;
      const out = batch;
      batch = [];
      sending = sending
        .then(async () => {
          await redis.rpush(chunksKey(threadId), out);
          await redis.publish(streamChannel(threadId), out.join('\n'));
        })
        .catch((error) => console.error('nitrolus: a chunk did not reach Redis', error));
      return sending;
    };
    const heartbeat = setInterval(() => void redis.pexpire(lockKey(threadId), lockMs).catch(() => undefined), lockMs / 3);
    const stopControl = await redis.subscribe(controlChannel(threadId), (message) => {
      const command = JSON.parse(message) as { type: 'abort' } | { type: 'steer'; message: UIMessage } | { type: 'publish'; chunk: UIMessageChunk };
      if (command.type === 'abort') run.abort.abort();
      else if (command.type === 'steer') run.inbox.push(command.message);
      else publish(command.chunk);
    });
    const publish = (chunk: UIMessageChunk) => {
      const bytes = run.publish(chunk);
      batch.push(`${seq++}\t${JSON.stringify(chunk)}`);
      if (batch.length === 1) queueMicrotask(() => void flush());
      return bytes;
    };
    return {
      ...run,
      threadId,
      abort: run.abort,
      inbox: run.inbox,
      done: run.done,
      subscribe: run.subscribe,
      publish,
      end() {
        batch.push(`${seq++}\t${DONE}`);
        clearInterval(heartbeat);
        run.end();
        void flush().then(async () => {
          await redis.pexpire(chunksKey(threadId), keepMs).catch(() => undefined);
          if ((await redis.get(lockKey(threadId))) === server) await redis.del(lockKey(threadId));
          await stopControl().catch(() => undefined);
        });
      },
    };
  }

  /** A run streaming on another server. */
  function remote(threadId: string): LiveRun {
    const command = (value: object) => void redis.publish(controlChannel(threadId), JSON.stringify(value)).catch(() => undefined);
    const abort = new AbortController();
    abort.signal.addEventListener('abort', () => command({ type: 'abort' }));
    const inbox = [] as UIMessage[];
    inbox.push = (...messages: UIMessage[]) => {
      for (const message of messages) command({ type: 'steer', message });
      return 0;
    };
    let finished!: () => void;
    const done = new Promise<void>((resolve) => (finished = resolve));
    // Ends with the run's last frame, or when its lock goes (a crashed server).
    void (async () => {
      const stop = await redis.subscribe(streamChannel(threadId), (message) => {
        if (message.endsWith(`\t${DONE}`)) finished();
      });
      while (await redis.get(lockKey(threadId))) {
        const settled = await Promise.race([done.then(() => true), new Promise((resolve) => setTimeout(resolve, 1000, false))]);
        if (settled) break;
      }
      finished();
      await stop();
    })();
    return {
      threadId,
      abort,
      inbox,
      done,
      publish(chunk) {
        command({ type: 'publish', chunk });
        return new Uint8Array();
      },
      end() {},
      subscribe(write, close) {
        let live = true;
        let stop: (() => Promise<void>) | undefined;
        const finish = () => {
          if (!live) return;
          live = false;
          write(encodeChunk(DONE));
          close();
          void stop?.();
        };
        const deliver = reader((bytes) => live && write(bytes), finish);
        void (async () => {
          const early: string[] = [];
          let ready = false;
          stop = await redis.subscribe(streamChannel(threadId), (message) => {
            for (const frame of frames(message)) ready ? deliver(frame) : early.push(frame);
          });
          for (const frame of await redis.lrange(chunksKey(threadId), 0, -1)) deliver(frame);
          ready = true;
          early.forEach(deliver);
          if (!(await redis.get(lockKey(threadId)))) finish();
        })();
        return () => {
          live = false;
          void stop?.();
        };
      },
    };
  }

  return {
    start,
    async active(threadId) {
      const mine = local.active(threadId) as LiveRun | undefined;
      if (mine) return mine;
      return (await redis.get(lockKey(threadId))) ? remote(threadId) : undefined;
    },
    watch(threadId, write) {
      let stop: (() => Promise<void>) | undefined;
      let live = true;
      void (async () => {
        const deliverFrom = () => reader((bytes) => live && write(bytes), () => undefined);
        let deliver = deliverFrom();
        stop = await redis.subscribe(streamChannel(threadId), (message) => {
          for (const frame of frames(message)) {
            // A new run starts its numbering again.
            if (frame.startsWith('0\t')) deliver = deliverFrom();
            deliver(frame);
          }
        });
        if (await redis.get(lockKey(threadId))) for (const frame of await redis.lrange(chunksKey(threadId), 0, -1)) deliver(frame);
      })();
      return () => {
        live = false;
        void stop?.();
      };
    },
  };
}

/**
 * Redis in memory, for tests and for trying the Redis stores in one
 * process. It runs nitrolus's own scripts, not arbitrary Lua.
 */
export function memoryRedisPort(): RedisPort {
  const values = new Map<string, string>();
  const hashes = new Map<string, Map<string, string>>();
  const lists = new Map<string, string[]>();
  const channels = new Map<string, Set<(message: string) => void>>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const expire = (key: string, ms: number) => {
    clearTimeout(timers.get(key));
    const timer = setTimeout(() => {
      values.delete(key);
      lists.delete(key);
      hashes.delete(key);
    }, ms);
    (timer as { unref?: () => void }).unref?.();
    timers.set(key, timer);
  };
  const del = (key: string) => {
    values.delete(key);
    lists.delete(key);
    hashes.delete(key);
    clearTimeout(timers.get(key));
  };
  return {
    get: async (key) => values.get(key) ?? null,
    async set(key, value, { nx, px } = {}) {
      if (nx && values.has(key)) return false;
      values.set(key, value);
      if (px) expire(key, px);
      return true;
    },
    del: async (key) => del(key),
    rpush: async (key, items) => void lists.set(key, [...(lists.get(key) ?? []), ...items]),
    lrange: async (key, start, stop) => (lists.get(key) ?? []).slice(start, stop === -1 ? undefined : stop + 1),
    pexpire: async (key, ms) => expire(key, ms),
    async publish(channel, message) {
      for (const listener of channels.get(channel) ?? []) queueMicrotask(() => listener(message));
    },
    async subscribe(channel, listener) {
      if (!channels.has(channel)) channels.set(channel, new Set());
      channels.get(channel)!.add(listener);
      return async () => void channels.get(channel)?.delete(listener);
    },
    async eval(script, [versionKey, bodyKey, continuationKey, ownerKey], args) {
      if (script === LIST_THREADS) return [...(hashes.get(versionKey!) ?? [])].flat();
      if (script === FORGET_THREADS) {
        const index = hashes.get(versionKey!);
        for (let i = 0; i < args.length; i += 2) if (index?.get(args[i]!) === args[i + 1]) index!.delete(args[i]!);
        return 1;
      }
      const hash = hashes.get(bodyKey!) ?? new Map<string, string>();
      const owner = hash.get('ownerId');
      if (script === READ_THREAD) return [values.get(versionKey!) ?? null, owner ?? null, hash.get('body') ?? null, values.get(continuationKey!) ?? null];
      if (script === SAVE_THREAD) {
        const [expected, ownerId, body, continuation, , id, summary] = args;
        const version = Number(values.get(versionKey!) ?? 0);
        if (owner && owner !== ownerId) return -2;
        if (expected !== '' && version !== Number(expected)) return -1;
        values.set(versionKey!, String(version + 1));
        hashes.set(bodyKey!, new Map([['ownerId', ownerId!], ['body', body!]]));
        if (continuation) values.set(continuationKey!, continuation);
        else values.delete(continuationKey!);
        hashes.set(ownerKey!, (hashes.get(ownerKey!) ?? new Map<string, string>()).set(id!, summary!));
        return version + 1;
      }
      if (script === TAKE_CONTINUATION) {
        if (owner !== args[0]) return null;
        const value = values.get(continuationKey!) ?? null;
        values.delete(continuationKey!);
        values.set(versionKey!, String(Number(values.get(versionKey!) ?? 0) + 1));
        return value;
      }
      if (script === DELETE_THREAD) {
        if (owner !== args[0]) return 0;
        [versionKey!, bodyKey!, continuationKey!].forEach(del);
        hashes.get(ownerKey!)?.delete(args[1]!);
        return 1;
      }
      throw new Error('memoryRedisPort runs only nitrolus scripts');
    },
  };
}
