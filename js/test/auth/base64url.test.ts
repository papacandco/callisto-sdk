import { describe, expect, it } from "vitest";
import { decodeBase64Url, decodeUtf8Base64Url, encodeBase64Url, encodeUtf8Base64Url } from "../../src/auth/base64url.js";

describe("base64url", () => {
  it("matches the RFC 4648 vectors without padding", () => {
    const vectors: Array<[string, string]> = [["", ""], ["f", "Zg"], ["fo", "Zm8"], ["foo", "Zm9v"], ["foob", "Zm9vYg"], ["fooba", "Zm9vYmE"], ["foobar", "Zm9vYmFy"]];
    for (const [text, encoded] of vectors) {
      expect(encodeUtf8Base64Url(text)).toBe(encoded);
      expect(decodeUtf8Base64Url(encoded)).toBe(text);
    }
  });

  it("uses - and _ and round-trips every byte", () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    const encoded = encodeBase64Url(all);

    expect(encoded).not.toMatch(/[+/=]/);
    expect(Array.from(decodeBase64Url(encoded))).toEqual(Array.from(all));
    expect(encodeBase64Url(Uint8Array.from([0xfb, 0xff]))).toBe("-_8");
  });

  it("tolerates padding and the standard alphabet, refuses anything else", () => {
    expect(decodeUtf8Base64Url("Zm9vYg==")).toBe("foob");
    expect(Array.from(decodeBase64Url("+/8="))).toEqual([0xfb, 0xff]);
    expect(() => decodeBase64Url("a b")).toThrow();
    expect(() => decodeBase64Url("Z")).toThrow();
    expect(() => decodeBase64Url("<script>")).toThrow();
  });
});
