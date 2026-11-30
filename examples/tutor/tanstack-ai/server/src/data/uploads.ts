/**
 * Images the learner attaches: uploaded before the turn, checked (declared
 * type and first bytes), kept in memory per user, served back to the page,
 * and read again when a turn sends them to the model.
 */
interface StoredFile {
  ownerId: string;
  mediaType: string;
  bytes: Uint8Array<ArrayBuffer>;
}
const files = new Map<string, StoredFile>();

const MAX_BYTES = 5 * 1024 * 1024;
/** Each allowed type and the bytes its files start with. */
const SIGNATURES: Record<string, (b: Uint8Array) => boolean> = {
  'image/png': (b) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x),
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/gif': (b) => String.fromCharCode(...b.slice(0, 4)) === 'GIF8',
  'image/webp': (b) => String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP',
};

export const FILE_PREFIX = '/api/chat/file/';

/** `POST /api/chat/upload` with the file as the body. */
export async function upload(request: Request, ownerId: string): Promise<Response> {
  const mediaType = (request.headers.get('content-type') ?? '').split(';')[0]!.trim();
  const check = SIGNATURES[mediaType];
  if (!check) return Response.json({ error: 'Only PNG, JPEG, GIF or WebP images can be attached.' }, { status: 415 });
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_BYTES) return Response.json({ error: 'Images must be under 5 MB.' }, { status: 413 });
  if (!check(bytes)) return Response.json({ error: "The file isn't the image it says it is." }, { status: 415 });
  const id = crypto.randomUUID();
  files.set(id, { ownerId, mediaType, bytes });
  return Response.json({ id, url: `${FILE_PREFIX}${id}`, mediaType });
}

/** `GET /api/chat/file/:id`. */
export function serveFile(request: Request, ownerId: string): Response {
  const file = fileAt(new URL(request.url).pathname, ownerId);
  if (!file) return new Response('Not found', { status: 404 });
  return new Response(file.bytes, { headers: { 'content-type': file.mediaType, 'cache-control': 'private, max-age=3600' } });
}

/** The stored file behind one of our URLs, if this user owns it. */
export function fileAt(url: string, ownerId: string): StoredFile | undefined {
  if (!url.startsWith(FILE_PREFIX)) return undefined;
  const file = files.get(url.slice(FILE_PREFIX.length));
  return file?.ownerId === ownerId ? file : undefined;
}
