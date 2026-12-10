// Byte ceilings and sizes. Sizes are UTF-8 bytes as
// they travel, never `String.length`: one "é" is 2 bytes, one emoji 4.

/** Largest view model, as UTF-8 JSON, a collection carries; a larger one becomes an error entry. */
export const MAX_VIEW_BYTES = 256 * 1024;

/** The number of bytes `text` takes as UTF-8, as `TextEncoder` would encode it. */
export function utf8Bytes(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && isLowSurrogate(text.charCodeAt(i + 1))) {
      bytes += 4;
      i++;
    }
    // Any other unit, a lone surrogate included (encoded as U+FFFD), takes 3.
    else bytes += 3;
  }
  return bytes;
}

const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;
