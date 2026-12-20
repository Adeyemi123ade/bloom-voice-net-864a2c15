export const FILE_PREFIX = "[file]";
// Encoded as: [file]url|mime|name|size|caption

export type FileMeta = {
  url: string;
  mime: string;
  name: string;
  size: number;
  caption: string;
};

export function encodeFileMessage(m: FileMeta): string {
  return `${FILE_PREFIX}${m.url}|${m.mime}|${encodeURIComponent(m.name)}|${m.size}|${encodeURIComponent(
    m.caption,
  )}`;
}

export function parseFileMessage(content: string): FileMeta | null {
  if (!content.startsWith(FILE_PREFIX)) return null;
  const body = content.slice(FILE_PREFIX.length);
  const parts = body.split("|");
  if (parts.length < 4) return null;
  const [url, mime, nameEnc, sizeStr, captionEnc = ""] = parts;
  return {
    url,
    mime: mime || "application/octet-stream",
    name: safeDecode(nameEnc),
    size: Number(sizeStr) || 0,
    caption: safeDecode(captionEnc),
  };
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
