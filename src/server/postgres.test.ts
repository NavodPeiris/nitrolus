import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { postgresThreadSchema, postgresThreadStore } from './postgres.js';

describe('postgresThreadStore', () => {
  let db: PGlite;
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(postgresThreadSchema('chat_threads'));
  });
  afterAll(() => db.close());

  const thread = {
    id: 't1',
    ownerId: 'u1',
    context: '{"page":"home"}',
    messages: [{ id: 'm1', role: 'user' as const, parts: [{ type: 'text' as const, text: 'Hi' }] }],
    continuation: null,
  };

  it('saves, versions, reads and deletes threads for their owner only', async () => {
    const store = postgresThreadStore(db, { table: 'chat_threads' });
    expect((await store.save(thread)).version).toBe(1);
    expect((await store.save({ ...thread, context: '{}' })).version).toBe(2);
    expect(await store.get('t1', 'u1')).toEqual({ ...thread, context: '{}', version: 2 });
    expect(await store.get('t1', 'u2')).toBeUndefined();
    await expect(store.save({ ...thread, ownerId: 'u2' })).rejects.toThrow('another user');
    expect(await store.delete('t1', 'u2')).toBe(false);
    expect(await store.delete('t1', 'u1')).toBe(true);
    expect(await store.get('t1', 'u1')).toBeUndefined();
  });

  it('hands a continuation out once', async () => {
    const store = postgresThreadStore(db, { table: 'chat_threads' });
    const continuation = { messageId: 'm2', digest: 'abc' } as never;
    await store.save({ ...thread, id: 't2', continuation });
    const taken = await Promise.all([store.takeContinuation('t2', 'u1'), store.takeContinuation('t2', 'u1')]);
    expect(taken.filter(Boolean)).toEqual([continuation]);
    expect(await store.takeContinuation('t2', 'u2')).toBeNull();
  });

  it('refuses table names that could inject SQL', () => {
    expect(() => postgresThreadStore(db, { table: 'x; drop table y' })).toThrow();
  });
});
