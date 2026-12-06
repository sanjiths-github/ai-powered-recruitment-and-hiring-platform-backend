import { unzipSync, strFromU8 } from 'fflate';

// Inspect file bytes rather than trusting browser names or Content-Type headers.
export function attachmentMime(bytes: Buffer): string | null {
  if (bytes.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP')
    return 'image/webp';
  if (bytes.length < 4 || bytes.readUInt16LE(0) !== 0x4b50) return null;
  try {
    let count = 0,
      size = 0;
    const files = unzipSync(bytes, {
      filter: (file) => {
        size += file.originalSize;
        if (
          ++count > 250 ||
          size > 20 * 1024 * 1024 ||
          file.originalSize > 1024 * 1024 ||
          /(^\/|\.\.|\\|vbaProject|embeddings\/|activeX\/)/i.test(file.name)
        )
          throw new Error('Unsupported document package.');
        return ['[Content_Types].xml', 'word/document.xml'].includes(file.name);
      },
    });
    if (!files['[Content_Types].xml'] || !files['word/document.xml']) return null;
    const types = strFromU8(files['[Content_Types].xml']);
    if (/macroEnabled|vbaProject|<!DOCTYPE|<!ENTITY/i.test(types)) return null;
    if (
      !types.includes(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
      )
    )
      return null;
    if (!strFromU8(files['word/document.xml']).includes('wordprocessingml/2006/main')) return null;
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  } catch {
    return null;
  }
}
