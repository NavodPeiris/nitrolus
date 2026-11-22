/** File types an attachment may be, with the extension stored files get. */
export const ATTACHMENT_EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};
/** A stored attachment id: a UUID and one of the extensions above. */
export const ATTACHMENT_ID_PATTERN = new RegExp(
  `^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\\.(${Object.values(ATTACHMENT_EXTENSIONS).join('|')})$`,
);

function matchesAvifSignature(bytes: Buffer) {
  if (bytes.length < 12 || bytes.subarray(4, 8).toString('ascii') !== 'ftyp')
    return false;
  const isAvif = (offset: number) =>
    ['avif', 'avis'].includes(
      bytes.subarray(offset, offset + 4).toString('ascii'),
    );
  if (isAvif(8)) return true;
  // A HEIF major brand (such as mif1) can declare AVIF compatibility in
  // four-byte brands after the minor version. Never search later media boxes.
  if (bytes.length < 16) return false;
  const boxSize = bytes.readUInt32BE(0);
  if (boxSize < 16 || boxSize > bytes.length || (boxSize - 16) % 4)
    return false;
  for (let offset = 16; offset < boxSize; offset += 4) {
    if (isAvif(offset)) return true;
  }
  return false;
}

/** Whether `bytes` start the way a `type` file does, so a renamed file of
 * another type is refused. */
export function matchesAttachmentSignature(type: string, bytes: Buffer) {
  switch (type) {
    case 'application/pdf':
      return bytes.subarray(0, 5).equals(Buffer.from('%PDF-'));
    case 'image/png':
      return bytes
        .subarray(0, 8)
        .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case 'image/jpeg':
      return bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    case 'image/gif':
      return bytes.subarray(0, 4).toString('ascii') === 'GIF8';
    case 'image/webp':
      return (
        bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
        bytes.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    case 'image/avif':
      return matchesAvifSignature(bytes);
    default:
      return false;
  }
}

/** A file the user uploaded, kept by the app's storage. */
export interface StoredAttachment {
  /** The SHA-256 of the bytes and an extension: the same file gets the same
   * id, so it's stored and sent once. */
  id: string;
  ownerId: string;
  name: string;
  mediaType: string;
  size: number;
  bytes: Uint8Array;
}

/** Where attachments live (S3, disk, a table). Each is read only by its
 * owner. */
export interface AttachmentStore {
  put(attachment: StoredAttachment): Promise<void>;
  get(id: string, ownerId: string): Promise<StoredAttachment | undefined>;
  /** A URL the model provider can fetch (a signed S3 link), so the bytes
   * aren't inlined into the request. Optional. */
  url?(id: string, ownerId: string): Promise<string | undefined>;
}

/** An attachment store in memory, for tests and local development. */
export function memoryAttachmentStore(): AttachmentStore {
  const files = new Map<string, StoredAttachment>();
  const key = (id: string, ownerId: string) => `${ownerId}\u0000${id}`;
  return {
    async put(attachment) {
      files.set(key(attachment.id, attachment.ownerId), attachment);
    },
    async get(id, ownerId) {
      return files.get(key(id, ownerId));
    },
  };
}

export interface AttachmentOptions {
  store: AttachmentStore;
  /** Media types users may attach. Types listed in `ATTACHMENT_EXTENSIONS`
   * are checked by their first bytes too. Defaults to all of those. */
  accept?: readonly string[];
  /** Largest file, in bytes. Default 10 MB. */
  maxBytes?: number;
  /** Most files in one message. Default 5. */
  maxPerMessage?: number;
}

/** How a message's file part points at an uploaded attachment. */
export const ATTACHMENT_URL_PREFIX = 'attachment:';

/** The problem with an upload or an attachment reference; `status` is the
 * HTTP status the client gets. */
export class AttachmentError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const accepted = (options: AttachmentOptions) =>
  options.accept ?? Object.keys(ATTACHMENT_EXTENSIONS);

/**
 * Reads the `file` field of a multipart upload, checks its type, size and
 * first bytes, and stores it under the hash of its bytes. Returns the file
 * part the client puts in its next message.
 */
export async function storeUpload(
  request: Request,
  ownerId: string,
  options: AttachmentOptions,
) {
  const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;
  const length = Number(request.headers.get('content-length') ?? 0);
  if (length > maxBytes + 64 * 1024) throw new AttachmentError(413, 'That file is too large');

  let file: FormDataEntryValue | null;
  try {
    file = (await request.formData()).get('file');
  } catch {
    throw new AttachmentError(400, 'Send the file as multipart form data');
  }
  if (!file || typeof file === 'string') throw new AttachmentError(400, 'Send one file in the "file" field');
  const mediaType = file.type.split(';')[0].trim().toLowerCase();
  if (!accepted(options).includes(mediaType))
    throw new AttachmentError(415, "That kind of file can't be attached");
  if (file.size > maxBytes) throw new AttachmentError(413, 'That file is too large');

  const bytes = Buffer.from(await file.arrayBuffer());
  if (ATTACHMENT_EXTENSIONS[mediaType] && !matchesAttachmentSignature(mediaType, bytes))
    throw new AttachmentError(415, `That file isn't really a ${ATTACHMENT_EXTENSIONS[mediaType]}`);

  const { createHash } = await import('node:crypto');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const id = `${hash}.${ATTACHMENT_EXTENSIONS[mediaType] ?? 'bin'}`;
  const name = file.name || id;
  if (!(await options.store.get(id, ownerId)))
    await options.store.put({ id, ownerId, name, mediaType, size: bytes.length, bytes });
  return {
    type: 'file' as const,
    mediaType,
    filename: name,
    url: `${ATTACHMENT_URL_PREFIX}${id}`,
  };
}

type FilePart = { type: 'file'; url: string; mediaType: string; filename?: string };
type AnyPart = { type: string };
type MessageLike = { role: string; parts: AnyPart[] };

const fileParts = (message: MessageLike) =>
  message.parts.filter((part): part is FilePart => part.type === 'file');

/**
 * Checks a new user message's files: each must be an attachment this user
 * uploaded (no inline data URLs or outside links), within the per-message
 * limit.
 */
export async function checkAttachments(
  message: MessageLike,
  ownerId: string,
  options: AttachmentOptions | undefined,
) {
  const files = fileParts(message);
  if (!files.length) return;
  if (!options) throw new AttachmentError(400, 'Attachments are turned off');
  if (files.length > (options.maxPerMessage ?? 5))
    throw new AttachmentError(413, 'Too many files in one message');
  for (const file of files) {
    const id = file.url.startsWith(ATTACHMENT_URL_PREFIX) ? file.url.slice(ATTACHMENT_URL_PREFIX.length) : undefined;
    const stored = id && (await options.store.get(id, ownerId));
    if (!stored) throw new AttachmentError(400, 'Upload files before sending them');
    file.mediaType = stored.mediaType;
  }
}

/**
 * `messages` with every attachment reference swapped for something the
 * model provider can read: the store's URL when it has one, else the bytes
 * as a data URL. Each file is read once per call.
 */
export async function resolveAttachments<MESSAGE extends MessageLike>(
  messages: MESSAGE[],
  ownerId: string,
  store: AttachmentStore,
): Promise<MESSAGE[]> {
  const cache = new Map<string, Promise<string | undefined>>();
  const resolve = (id: string) => {
    if (!cache.has(id))
      cache.set(
        id,
        (async () => {
          const url = await store.url?.(id, ownerId);
          if (url) return url;
          const file = await store.get(id, ownerId);
          return file && `data:${file.mediaType};base64,${Buffer.from(file.bytes).toString('base64')}`;
        })(),
      );
    return cache.get(id)!;
  };
  return Promise.all(
    messages.map(async (message) => {
      if (!fileParts(message).some((part) => part.url.startsWith(ATTACHMENT_URL_PREFIX))) return message;
      const parts = await Promise.all(
        message.parts.map(async (part) => {
          if (part.type !== 'file' || !(part as FilePart).url.startsWith(ATTACHMENT_URL_PREFIX)) return part;
          const url = await resolve((part as FilePart).url.slice(ATTACHMENT_URL_PREFIX.length));
          // A file that's gone becomes a note, so the turn still runs.
          return url
            ? { ...part, url }
            : { type: 'text', text: `[The file ${(part as FilePart).filename ?? ''} is no longer available.]` };
        }),
      );
      return { ...message, parts };
    }),
  );
}
