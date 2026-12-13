/**
 * Decoding of contents API responses for HH-GH-024.
 *
 * @module services/actions/file-content
 */

/** A decoded file, a file too large for the contents API, or not a file. */
export type FileContent = { text: string } | { tooLarge: true } | undefined;

/**
 * Decode a contents API response. Files over 1 MB come back with no content (`encoding: "none"`);
 * they are reported as too large rather than read as empty, so padding a file cannot hide what it
 * uses.
 */
export function decodeFileContent(data: unknown): FileContent {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
  const file = data as { content?: unknown; encoding?: unknown; size?: unknown };
  if (typeof file.content !== 'string') return undefined;
  if (file.encoding === 'none' || (file.content === '' && Number(file.size) > 0)) {
    return { tooLarge: true };
  }
  const encoding = file.encoding === 'base64' ? 'base64' : 'utf8';
  return { text: Buffer.from(file.content, encoding).toString('utf8') };
}
