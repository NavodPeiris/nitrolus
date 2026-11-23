// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { uploadFileParts, type FilePart } from './attachments.js';

describe('uploadFileParts', () => {
  const dataPart: FilePart = {
    type: 'file',
    mediaType: 'application/pdf',
    filename: 'resume.pdf',
    url: `data:application/pdf;base64,${btoa('%PDF-1.7')}`,
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uploads data-URL parts and swaps in the stored URL', async () => {
    const upload = vi.fn((file: File) =>
      Promise.resolve({ url: `https://files.test/${file.name}` }),
    );
    const storedPart: FilePart = {
      type: 'file',
      mediaType: 'image/png',
      filename: 'cat.png',
      url: 'https://files.test/cat.png',
    };

    const parts = await uploadFileParts([dataPart, storedPart], upload);

    expect(parts).toEqual([
      { ...dataPart, url: 'https://files.test/resume.pdf' },
      storedPart,
    ]);
    expect(upload).toHaveBeenCalledTimes(1);
    const [file] = upload.mock.calls[0] ?? [];
    expect(file?.name).toBe('resume.pdf');
    expect(file?.type).toBe('application/pdf');
    expect(await file?.text()).toBe('%PDF-1.7');
  });

  it("rejects without uploading when a part can't be read", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(null, { status: 500 }))),
    );
    const upload = vi.fn();

    await expect(uploadFileParts([dataPart], upload)).rejects.toThrow(
      "Couldn't read resume.pdf",
    );
    expect(upload).not.toHaveBeenCalled();
  });

  it('rejects storage failures without replacing the original attachment', async () => {
    const parts = [{ ...dataPart }];
    const upload = vi.fn().mockRejectedValue(new Error('Upload unavailable'));
    await expect(uploadFileParts(parts, upload)).rejects.toThrow(
      'Upload unavailable',
    );
    expect(parts).toEqual([dataPart]);
  });
});
