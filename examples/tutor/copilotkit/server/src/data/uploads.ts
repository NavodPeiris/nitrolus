import { randomUUID } from 'node:crypto';

/** Images the learner attaches: uploaded before the turn, checked (declared
 * type and first bytes), kept in memory, served back, and read into the
 * model's message by the agent. */
interface Upload {
  ownerId: string;
  mediaType: string;
  data: Buffer;
}
const uploads = new Map<string, Upload>();

const MAX_BYTES = 5 * 1024 * 1024;
/** Each allowed type and how its bytes start. */
const SIGNATURES: Record<string, (b: Buffer) => boolean> = {
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/gif': (b) => b.subarray(0, 6).toString('latin1') === 'GIF87a' || b.subarray(0, 6).toString('latin1') === 'GIF89a',
  'image/webp': (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};

export const FILE_PREFIX = '/api/files/';

/** `POST /api/upload` with the file as the body: `{ url, mediaType }` or a 4xx. */
export function storeUpload(ownerId: string, declaredType: string, data: Buffer) {
  const mediaType = declaredType.split(';')[0]!.trim().toLowerCase();
  const check = SIGNATURES[mediaType];
  if (!check) return { status: 415, body: { error: 'Only PNG, JPEG, GIF and WebP images can be attached.' } };
  if (data.length === 0 || data.length > MAX_BYTES) return { status: 413, body: { error: 'Images must be under 5 MB.' } };
  if (!check(data)) return { status: 415, body: { error: "The file isn't the image its type says." } };
  const id = randomUUID();
  uploads.set(id, { ownerId, mediaType, data });
  return { status: 200, body: { url: `${FILE_PREFIX}${id}`, mediaType } };
}

/** An upload by its served path, for its owner only. */
export function findUpload(ownerId: string, url: string) {
  if (!url.startsWith(FILE_PREFIX)) return undefined;
  const found = uploads.get(url.slice(FILE_PREFIX.length));
  return found && found.ownerId === ownerId ? found : undefined;
}
