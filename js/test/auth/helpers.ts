import { webcrypto } from "node:crypto";
import { encodeBase64Url, encodeUtf8Base64Url } from "../../src/auth/base64url.js";

export const URL_BASE = "https://auth.example.test";
export const REF = "abcdefghij12";
export const ISSUER = `${URL_BASE}/p/${REF}`;

export interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type Reply = { status?: number; json?: unknown; headers?: Record<string, string> } | Error;

/** A fetch that answers from a queue (or a function) and records every call. */
export function scripted(replies: Reply[] | ((call: Call) => Reply)): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const queue = Array.isArray(replies) ? [...replies] : null;
  const fn = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const call: Call = { url: String(url), method: init?.method ?? "GET", headers, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const reply = queue ? queue.shift() : (replies as (c: Call) => Reply)(call);
    if (!reply) throw new Error(`unexpected call ${call.method} ${call.url}`);
    if (reply instanceof Error) throw reply;
    return new Response(reply.json === undefined ? null : JSON.stringify(reply.json), {
      status: reply.status ?? 200,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  };
  return { fetch: fn as unknown as typeof fetch, calls };
}

export function tokens(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { access_token: "access-1", token_type: "bearer", expires_in: 900, refresh_token: "refresh-1", user_id: "11111111-1111-4111-8111-111111111111", ...over };
}

// ---- JWT signing for the server tests --------------------------------------

export interface Signer {
  kid: string;
  jwk: Record<string, unknown>;
  sign(claims: Record<string, unknown>, header?: Record<string, unknown>): Promise<string>;
}

export async function makeSigner(kid = "kid-1"): Promise<Signer> {
  const pair = (await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as webcrypto.CryptoKeyPair;
  const exported = (await webcrypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>;
  const jwk = { kty: "EC", crv: "P-256", x: exported.x, y: exported.y, kid, alg: "ES256", use: "sig" };

  return {
    kid,
    jwk,
    async sign(claims, header = {}) {
      const head = encodeUtf8Base64Url(JSON.stringify({ alg: "ES256", typ: "JWT", kid, ...header }));
      const body = encodeUtf8Base64Url(JSON.stringify(claims));
      const sig = await webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(`${head}.${body}`));
      return `${head}.${body}.${encodeBase64Url(sig)}`;
    },
  };
}

export function claims(now: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { iss: ISSUER, aud: REF, sub: "11111111-1111-4111-8111-111111111111", sid: "s1", iat: now, exp: now + 900, trust: 1, amr: ["pwd"], ...over };
}
