/**
 * base64url (RFC 4648 §5, no padding): the encoding of JWTs, JWKs and
 * WebAuthn. Works in browsers and in Node 18+ without Buffer.
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function encodeBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = "";
  for (let i = 0; i < data.length; i += 3) {
    const a = data[i];
    const b = data[i + 1];
    const c = data[i + 2];
    out += ALPHABET[a >> 2];
    out += ALPHABET[((a & 3) << 4) | ((b ?? 0) >> 4)];
    if (b !== undefined) out += ALPHABET[((b & 15) << 2) | ((c ?? 0) >> 6)];
    if (c !== undefined) out += ALPHABET[c & 63];
  }
  return out;
}

/** Decode base64url (padding and the standard alphabet are tolerated). Throws on any other character. */
export function decodeBase64Url(text: string): Uint8Array {
  const clean = text.replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of clean) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) throw new Error("invalid base64url");
    buffer = (buffer << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
      buffer &= (1 << bits) - 1;
    }
  }
  if (clean.length % 4 === 1) throw new Error("invalid base64url");
  return Uint8Array.from(bytes);
}

export function encodeUtf8Base64Url(text: string): string {
  return encodeBase64Url(new TextEncoder().encode(text));
}

export function decodeUtf8Base64Url(text: string): string {
  return new TextDecoder().decode(decodeBase64Url(text));
}
