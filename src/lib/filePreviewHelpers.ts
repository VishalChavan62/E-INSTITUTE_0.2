// src/lib/filePreviewHelpers.ts
export const PREVIEWABLE_FILE_EXTENSIONS = new Set([
  'pdf',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'txt',
]);

export const getPreviewFileExtension = (pathOrUrl: string): string => {
  const cleaned = String(pathOrUrl ?? '').trim().split('?')[0].split('#')[0];
  let segment = cleaned.split('/').pop() ?? '';
  try {
    segment = decodeURIComponent(segment);
  } catch {
    // Keep raw segment if percent-encoding is malformed
  }
  const dotIndex = segment.lastIndexOf('.');
  if (dotIndex <= 0 || dotIndex === segment.length - 1) return '';
  return segment.slice(dotIndex + 1).toLowerCase();
};

export const getUnsupportedPreviewMessage = (pathOrUrl: string): string | null => {
  const ext = getPreviewFileExtension(pathOrUrl);
  if (ext && PREVIEWABLE_FILE_EXTENSIONS.has(ext)) return null;
  const label = ext ? `.${ext.toUpperCase()} files` : 'this file format';
  return `Preview is not available for ${label} in the browser. Click "Download" to open the original file.`;
};
