/**
 * Text that came from GitHub (repository names, descriptions built from workflow content) is
 * printed to the auditor's terminal. Control characters are replaced so that such text cannot
 * move the cursor, clear the screen or rewrite earlier output.
 *
 * @module utils/terminal-text
 */

/** C0 controls, DEL, and C1 controls (which include the 8-bit CSI). */
function isControl(code: number): boolean {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
}

/** Replace control characters with `?`. */
export function terminalSafe(text: string): string {
  let safe = '';
  for (const character of text) {
    safe += isControl(character.codePointAt(0) ?? 0) ? '?' : character;
  }
  return safe;
}
