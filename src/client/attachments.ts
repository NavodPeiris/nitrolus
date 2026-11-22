/** A file part as messages carry it (the AI SDK's `FileUIPart`). */
export interface FilePart {
  type: "file";
  mediaType: string;
  filename?: string;
  url: string;
}

/** What a chat accepts, checked over the whole selection before anything is
 * uploaded or sent. */
export interface AttachmentPolicy {
  /** Whether a file's type is accepted. Check the MIME type first (reliable
   * for images and PDFs) and the extension where the OS may report none. */
  accepts: (file: File) => boolean;
  /** Files read as prompt text instead of being uploaded (CSV, TXT...). */
  isText?: (file: File) => boolean;
  maxCount: number;
  /** All files together. */
  maxTotalBytes: number;
  /** The text files together, before and after reading (names, fences and
   * replacement characters can grow them). */
  maxTextBytes?: number;
  messages: {
    type: string;
    count: string;
    size: string;
    text?: string;
  };
}

export type ReadAttachment = { kind: "part"; part: FilePart } | { kind: "text"; content: string };

/** A file as the message carries it: text files as a fenced block of prompt
 * text, everything else as a data-URL file part to upload. */
export const readAttachment = (file: File, policy: Pick<AttachmentPolicy, "isText">, fallbackType?: (file: File) => string | undefined): Promise<ReadAttachment> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    if (policy.isText?.(file)) {
      reader.onload = () => resolve({ kind: "text", content: `\n\nAttached file (${file.name}):\n\`\`\`\n${reader.result as string}\n\`\`\`` });
      reader.readAsText(file);
    } else {
      reader.onload = () =>
        resolve({
          kind: "part",
          part: {
            type: "file",
            mediaType: file.type || fallbackType?.(file) || "application/octet-stream",
            filename: file.name,
            url: reader.result as string,
          },
        });
      reader.readAsDataURL(file);
    }
  });

/**
 * Checks a whole selection against `policy`, then reads it: the text to
 * append to the message and the file parts to upload. Throws an `Error` with
 * the policy's message, leaving the caller's draft and files as they were.
 */
export async function prepareAttachments(files: File[], policy: AttachmentPolicy, fallbackType?: (file: File) => string | undefined) {
  const { messages } = policy;
  if (files.some((file) => !policy.accepts(file))) throw new Error(messages.type);
  if (files.length > policy.maxCount) throw new Error(messages.count);
  if (files.reduce((sum, file) => sum + file.size, 0) > policy.maxTotalBytes) throw new Error(messages.size);
  const textLimit = policy.maxTextBytes;
  const textMessage = messages.text ?? messages.size;
  if (textLimit !== undefined && files.filter((file) => policy.isText?.(file)).reduce((sum, file) => sum + file.size, 0) > textLimit)
    throw new Error(textMessage);
  const read = await Promise.all(files.map((file) => readAttachment(file, policy, fallbackType)));
  const textAppend = read.flatMap((item) => (item.kind === "text" ? [item.content] : [])).join("");
  if (textLimit !== undefined && new TextEncoder().encode(textAppend).byteLength > textLimit) throw new Error(textMessage);
  return { textAppend, fileParts: read.flatMap((item) => (item.kind === "part" ? [item.part] : [])) };
}

/**
 * Uploads every data-URL file part and swaps in the stored file's URL, so
 * the message references the file instead of carrying it as base64 in the
 * history. Parts already pointing at a URL are left as they are.
 * `onUploaded` gets each upload's URL and bytes, e.g. to show the sender's
 * own copy right away (`rememberLocalPreview`).
 */
export const uploadFileParts = <PART extends FilePart>(
  parts: PART[],
  upload: (file: File) => Promise<{ url: string }>,
  onUploaded?: (url: string, blob: Blob, part: PART) => void,
): Promise<PART[]> =>
  Promise.all(
    parts.map(async (part) => {
      if (!part.url.startsWith("data:")) return part;
      const response = await fetch(part.url);
      if (!response.ok) throw new Error(`Couldn't read ${part.filename ?? "the attachment"}`);
      const blob = await response.blob();
      const { url } = await upload(new File([blob], part.filename ?? "attachment", { type: part.mediaType }));
      onUploaded?.(url, new Blob([blob], { type: part.mediaType }), part);
      return { ...part, url };
    }),
  );

/**
 * Files this tab just sent, by the URL their upload returned, so the message
 * shows the sender's own copy instead of fetching it back. Kept per owner, so
 * a later sign-in in the same tab never sees another user's file.
 */
const previews = new Map<string, { ownerId: string; url: string }>();

export function rememberLocalPreview(remoteUrl: string, blob: Blob, ownerId: string | undefined) {
  if (!ownerId || previews.has(remoteUrl)) return;
  previews.set(remoteUrl, { ownerId, url: URL.createObjectURL(blob) });
}

export function localPreviewFor(remoteUrl: string | undefined, ownerId: string | undefined): string | undefined {
  if (!remoteUrl || !ownerId) return undefined;
  const preview = previews.get(remoteUrl);
  return preview?.ownerId === ownerId ? preview.url : undefined;
}

/** A blob from an inline `data:` URL of one of `types`, decoded locally
 * (never fetched), or undefined. For attachments saved before uploads. */
export function blobFromDataUrl(reference: string, isType: (mediaType: string) => boolean): Blob | undefined {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(reference);
  if (!match?.[1] || match[2] === undefined || !isType(match[1])) return undefined;
  try {
    return new Blob([Uint8Array.from(atob(match[2]), (char) => char.charCodeAt(0))], { type: match[1] });
  } catch {
    return undefined;
  }
}

/** An attachment as shown in a message or the composer. */
export interface AttachmentData {
  id: string;
  type: "file" | "source-document";
  filename?: string;
  title?: string;
  url?: string;
  mediaType?: string;
}

export type AttachmentMediaCategory = "image" | "video" | "audio" | "document" | "source" | "unknown";

export function attachmentCategory(data: AttachmentData): AttachmentMediaCategory {
  if (data.type === "source-document") return "source";
  const mediaType = data.mediaType ?? "";
  if (mediaType.startsWith("image/")) return "image";
  if (mediaType.startsWith("video/")) return "video";
  if (mediaType.startsWith("audio/")) return "audio";
  if (mediaType.startsWith("application/") || mediaType.startsWith("text/")) return "document";
  return "unknown";
}

export function attachmentLabel(data: AttachmentData): string {
  if (data.type === "source-document") return data.title || data.filename || "Source";
  return data.filename || (attachmentCategory(data) === "image" ? "Image" : "Attachment");
}
