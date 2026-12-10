import { describe, expect, it, vi } from "vitest";
import {
  AuthTokenError,
  CallistoAuthVerifier,
  bearerToken,
  createVerifier,
  hasScopes,
  protectedResourceHandler,
  protectedResourceMetadata,
  protectedResourceMetadataUrl,
  requireTrust,
  verifyBearer,
} from "../../src/auth/index.js";
import { encodeUtf8Base64Url } from "../../src/auth/base64url.js";
import { ISSUER, REF, URL_BASE, claims, makeSigner, scripted } from "./helpers.js";

const NOW_S = 1_800_000_000;
const NOW_MS = NOW_S * 1000;

async function setup(over: Record<string, unknown> = {}) {
  const signer = await makeSigner();
  const jwks = scripted(() => ({ json: { keys: [signer.jwk] } }));
  const verifier = new CallistoAuthVerifier({ issuer: ISSUER, fetch: jwks.fetch, now: () => NOW_MS, ...over });
  return { signer, jwks, verifier };
}

async function reason(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AuthTokenError) return error.reason;
    throw error;
  }
  return "accepted";
}

describe("token verification", () => {
  it("accepts a valid token and returns its claims", async () => {
    const { signer, verifier, jwks } = await setup();
    const token = await signer.sign(claims(NOW_S, { trust: 2, acr: "trust:2", amr: ["pwd", "passkey"], org_id: "o1", org_role: "admin" }));

    const out = await verifier.verify(token);

    expect(out).toMatchObject({ sub: "11111111-1111-4111-8111-111111111111", trust: 2, acr: "trust:2", org_id: "o1", org_role: "admin" });
    expect(jwks.calls[0].url).toBe(`${ISSUER}/.well-known/jwks.json`);
  });

  it("caches the JWKS", async () => {
    const { signer, verifier, jwks } = await setup();
    const token = await signer.sign(claims(NOW_S));

    await verifier.verify(token);
    await verifier.verify(token);
    await verifier.verify(token);

    expect(jwks.calls).toHaveLength(1);
  });

  it("builds the issuer from url and ref", async () => {
    const signer = await makeSigner();
    const jwks = scripted(() => ({ json: { keys: [signer.jwk] } }));
    const verifier = createVerifier({ url: URL_BASE + "/", projectRef: REF, fetch: jwks.fetch, now: () => NOW_MS });

    await verifier.verify(await signer.sign(claims(NOW_S)));
    expect(jwks.calls[0].url).toBe(`${URL_BASE}/p/${REF}/.well-known/jwks.json`);
  });

  it("refuses a bad signature, a tampered payload and a foreign key", async () => {
    const { signer, verifier } = await setup();
    const other = await makeSigner();
    const token = await signer.sign(claims(NOW_S, { trust: 1 }));
    const [h, , s] = token.split(".");
    const forged = `${h}.${encodeUtf8Base64Url(JSON.stringify(claims(NOW_S, { trust: 3 })))}.${s}`;

    expect(await reason(verifier.verify(forged))).toBe("bad_signature");
    expect(await reason(verifier.verify(await other.sign(claims(NOW_S))))).toBe("bad_signature");
    expect(await reason(verifier.verify(token.slice(0, -4) + "AAAA"))).toBe("bad_signature");
  });

  it("never trusts the token's algorithm: none, HS256 and others are refused", async () => {
    const { signer, verifier } = await setup();

    for (const alg of ["none", "HS256", "RS256", "ES384"]) {
      const token = await signer.sign(claims(NOW_S), { alg });
      expect(await reason(verifier.verify(token)), alg).toBe("unsupported_algorithm");
    }
    const unsigned = `${encodeUtf8Base64Url(JSON.stringify({ alg: "none", kid: "kid-1" }))}.${encodeUtf8Base64Url(JSON.stringify(claims(NOW_S)))}.`;
    expect(await reason(verifier.verify(unsigned))).toBe("malformed");
    expect(await reason(verifier.verify(await signer.sign(claims(NOW_S), { kid: "" })))).toBe("unsupported_algorithm");
  });

  it("refuses an expired token (with a small tolerance), a wrong issuer and a wrong audience", async () => {
    const { signer, verifier } = await setup();

    expect(await reason(verifier.verify(await signer.sign(claims(NOW_S - 1000, { exp: NOW_S - 10 }))))).toBe("expired");
    expect(await reason(verifier.verify(await signer.sign(claims(NOW_S - 1000, { exp: NOW_S - 3 }))))).toBe("accepted");
    expect(await reason(verifier.verify(await signer.sign(claims(NOW_S, { iss: "https://evil.example/p/" + REF }))))).toBe("wrong_issuer");
    expect(await reason(verifier.verify(await signer.sign(claims(NOW_S, { aud: "otherproject" }))))).toBe("wrong_audience");
    expect(await reason(verifier.verify(await signer.sign(claims(NOW_S, { nbf: NOW_S + 600 }))))).toBe("not_yet_valid");
    expect(await reason(verifier.verify(await signer.sign(claims(NOW_S, { sub: "" }))))).toBe("no_subject");
  });

  it("the audience can be widened or switched off for OAuth clients", async () => {
    const wide = await setup({ audience: [REF, "client-1"] });
    expect(await reason(wide.verifier.verify(await wide.signer.sign(claims(NOW_S, { aud: "client-1" }))))).toBe("accepted");

    const off = await setup({ audience: false });
    expect(await reason(off.verifier.verify(await off.signer.sign(claims(NOW_S, { aud: "anything" }))))).toBe("accepted");
  });

  it("refuses malformed tokens without throwing anything else", async () => {
    const { verifier } = await setup();

    for (const token of ["", "a", "a.b", "a.b.c.d", "..", "a..c", "%%%.%%%.%%%", `${encodeUtf8Base64Url("{")}.${encodeUtf8Base64Url("{")}.AAAA`]) {
      expect(await reason(verifier.verify(token)), token).toBe("malformed");
    }
  });

  it("a rotated key: an unknown kid refetches once, then is rate limited", async () => {
    const old = await makeSigner("kid-old");
    const fresh = await makeSigner("kid-new");
    let published = [old.jwk];
    let nowMs = NOW_MS;
    const jwks = scripted(() => ({ json: { keys: published } }));
    const verifier = new CallistoAuthVerifier({ issuer: ISSUER, fetch: jwks.fetch, now: () => nowMs, refetchCooldownMs: 30_000 });

    expect(await reason(verifier.verify(await old.sign(claims(NOW_S))))).toBe("accepted");
    published = [old.jwk, fresh.jwk];
    nowMs += 31_000;
    expect(await reason(verifier.verify(await fresh.sign(claims(NOW_S + 31))))).toBe("accepted");
    expect(jwks.calls).toHaveLength(2);

    // A stranger's kid costs one refetch per cooldown, not one per request.
    const stranger = await makeSigner("kid-stranger");
    for (let i = 0; i < 5; i++) {
      expect(await reason(verifier.verify(await stranger.sign(claims(NOW_S + 31))))).toBe("unknown_key");
    }
    expect(jwks.calls.length).toBeLessThanOrEqual(3);
  });

  it("keeps verifying with the cached keys when the JWKS endpoint is down, and fails closed with none", async () => {
    const signer = await makeSigner();
    let up = true;
    let nowMs = NOW_MS;
    const jwks = scripted(() => (up ? { json: { keys: [signer.jwk] } } : { status: 503, json: {} }));
    const verifier = new CallistoAuthVerifier({ issuer: ISSUER, fetch: jwks.fetch, now: () => nowMs, jwksTtlMs: 1000 });

    expect(await reason(verifier.verify(await signer.sign(claims(NOW_S))))).toBe("accepted");
    up = false;
    nowMs += 10_000;
    expect(await reason(verifier.verify(await signer.sign(claims(NOW_S + 10))))).toBe("accepted");

    const cold = new CallistoAuthVerifier({ issuer: ISSUER, fetch: jwks.fetch, now: () => nowMs });
    expect(await reason(cold.verify(await signer.sign(claims(NOW_S + 10))))).toBe("jwks_unavailable");
  });

  it("ignores keys that are not ES256 signing keys", async () => {
    const signer = await makeSigner();
    const jwks = scripted(() => ({ json: { keys: [{ ...signer.jwk, alg: "RS256" }, { ...signer.jwk, use: "enc" }, { kty: "oct", kid: "kid-1", k: "x" }] } }));
    const verifier = new CallistoAuthVerifier({ issuer: ISSUER, fetch: jwks.fetch, now: () => NOW_MS });

    expect(await reason(verifier.verify(await signer.sign(claims(NOW_S))))).toBe("jwks_unavailable");
  });
});

describe("bearer helpers", () => {
  it("extracts only a well-formed bearer token", () => {
    expect(bearerToken("Bearer abc.def.ghi")).toBe("abc.def.ghi");
    expect(bearerToken("bearer abc")).toBe("abc");
    expect(bearerToken(["Bearer abc"])).toBe("abc");
    for (const bad of [undefined, "", "Basic abc", "Bearer", "Bearer a b", "Bearer <script>"]) {
      expect(bearerToken(bad as string | undefined), String(bad)).toBeNull();
    }
  });

  it("checks OAuth scopes", () => {
    const c = { scope: "openid orders:read" } as never;

    expect(hasScopes(c, ["orders:read"])).toBe(true);
    expect(hasScopes(c, ["orders:read", "orders:write"])).toBe(false);
    expect(hasScopes({} as never, ["x"])).toBe(false);
    expect(hasScopes({} as never, [])).toBe(true);
  });

  it("verifyBearer: missing, valid, and scope refusal", async () => {
    const { signer, verifier } = await setup();
    const token = await signer.sign(claims(NOW_S, { scope: "orders:read" }));

    expect(await reason(verifyBearer(undefined, verifier))).toBe("missing");
    expect((await verifyBearer(`Bearer ${token}`, verifier, { scopes: ["orders:read"] })).sub).toBeTruthy();
    expect(await reason(verifyBearer(`Bearer ${token}`, verifier, { scopes: ["orders:write"] }))).toBe("insufficient_scope");
  });
});

interface Out {
  status?: number;
  headers: Record<string, string>;
  body?: unknown;
}

function express(authorization?: string) {
  const out: Out = { headers: {} };
  const res = {
    status(code: number) {
      out.status = code;
      return res;
    },
    set(name: string, value: string) {
      out.headers[name] = value;
      return res;
    },
    json(body: unknown) {
      out.body = body;
      return res;
    },
  };
  const req: { headers: Record<string, string | undefined>; auth?: unknown } = { headers: { authorization } };
  const next = vi.fn();
  return { req, res, next, out };
}

describe("requireTrust middleware", () => {
  it("rejects a level outside 0..3 at set-up time", async () => {
    const { verifier } = await setup();

    for (const level of [-1, 4, 1.5, NaN]) expect(() => requireTrust(level, verifier)).toThrow(RangeError);
  });

  it("lets a token at or above the level through and exposes the claims", async () => {
    const { signer, verifier } = await setup();
    const call = express(`Bearer ${await signer.sign(claims(NOW_S, { trust: 2 }))}`);

    await requireTrust(2, verifier)(call.req, call.res, call.next);

    expect(call.next).toHaveBeenCalledWith();
    expect((call.req.auth as { trust: number }).trust).toBe(2);
    expect(call.out.status).toBeUndefined();
  });

  it("answers 403 step_up_required with an RFC 9470 challenge when the trust is too low", async () => {
    const { signer, verifier } = await setup();
    const call = express(`Bearer ${await signer.sign(claims(NOW_S, { trust: 1 }))}`);

    await requireTrust(3, verifier)(call.req, call.res, call.next);

    expect(call.next).not.toHaveBeenCalled();
    expect(call.out.status).toBe(403);
    expect(call.out.body).toEqual({ error: "step_up_required", required: { min_trust: 3 } });
    expect(call.out.headers["WWW-Authenticate"]).toBe('Bearer error="insufficient_user_authentication", acr_values="trust:3"');
    expect(call.req.auth).toBeUndefined();
  });

  it("answers 401 without a token (pointing MCP clients at the metadata) and with a bad one", async () => {
    const { signer, verifier } = await setup();
    const metadata = "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";

    const none = express();
    await requireTrust(1, verifier, { resourceMetadataUrl: metadata })(none.req, none.res, none.next);
    expect(none.out.status).toBe(401);
    expect(none.out.headers["WWW-Authenticate"]).toBe(`Bearer resource_metadata="${metadata}"`);
    expect(none.out.body).toEqual({ error: "unauthorized" });

    const bad = express(`Bearer ${(await signer.sign(claims(NOW_S))).slice(0, -3)}AAA`);
    await requireTrust(1, verifier)(bad.req, bad.res, bad.next);
    expect(bad.out.status).toBe(401);
    expect(bad.out.headers["WWW-Authenticate"]).toBe('Bearer error="invalid_token"');
    expect(bad.next).not.toHaveBeenCalled();
  });

  it("trust 0 is 'any valid token'", async () => {
    const { signer, verifier } = await setup();
    const call = express(`Bearer ${await signer.sign(claims(NOW_S, { trust: 0 }))}`);

    await requireTrust(0, verifier)(call.req, call.res, call.next);

    expect(call.next).toHaveBeenCalled();
  });

  it("a token without a trust claim counts as 0", async () => {
    const { signer, verifier } = await setup();
    const { trust: _t, ...rest } = claims(NOW_S);
    const call = express(`Bearer ${await signer.sign(rest)}`);

    await requireTrust(1, verifier)(call.req, call.res, call.next);

    expect(call.out.status).toBe(403);
  });

  it("fails closed with 503 when the keys cannot be fetched and none are cached", async () => {
    const signer = await makeSigner();
    const jwks = scripted(() => ({ status: 500, json: {} }));
    const verifier = new CallistoAuthVerifier({ issuer: ISSUER, fetch: jwks.fetch, now: () => NOW_MS });
    const call = express(`Bearer ${await signer.sign(claims(NOW_S))}`);

    await requireTrust(0, verifier)(call.req, call.res, call.next);

    expect(call.out.status).toBe(503);
    expect(call.next).not.toHaveBeenCalled();
  });

  it("enforces OAuth scopes with 403 insufficient_scope", async () => {
    const { signer, verifier } = await setup();
    const call = express(`Bearer ${await signer.sign(claims(NOW_S, { scope: "openid" }))}`);

    await requireTrust(1, verifier, { scopes: ["orders:read"] })(call.req, call.res, call.next);

    expect(call.out.status).toBe(403);
    expect(call.out.headers["WWW-Authenticate"]).toBe('Bearer error="insufficient_scope", scope="orders:read"');
  });

  it("strips quotes and line breaks from anything put in a header", async () => {
    const { verifier } = await setup();
    const call = express();

    await requireTrust(1, verifier, { resourceMetadataUrl: 'https://x.example/"\r\nSet-Cookie: a=b' })(call.req, call.res, call.next);

    expect(call.out.headers["WWW-Authenticate"]).not.toMatch(/[\r\n]/);
    expect(call.out.headers["WWW-Authenticate"]).toBe('Bearer resource_metadata="https://x.example/Set-Cookie: a=b"');
  });
});

describe("MCP protected resource metadata (RFC 9728)", () => {
  it("builds the document", () => {
    expect(protectedResourceMetadata({ resource: "https://mcp.example.com/mcp", authorizationServers: [ISSUER], scopesSupported: ["orders:read"], resourceName: "Orders" })).toEqual({
      resource: "https://mcp.example.com/mcp",
      authorization_servers: [ISSUER],
      bearer_methods_supported: ["header"],
      scopes_supported: ["orders:read"],
      resource_name: "Orders",
    });
    expect(protectedResourceMetadata({ resource: "https://mcp.example.com", authorizationServers: [ISSUER] })).not.toHaveProperty("scopes_supported");
  });

  it("puts the well-known segment between host and path", () => {
    expect(protectedResourceMetadataUrl("https://mcp.example.com/mcp")).toBe("https://mcp.example.com/.well-known/oauth-protected-resource/mcp");
    expect(protectedResourceMetadataUrl("https://mcp.example.com/")).toBe("https://mcp.example.com/.well-known/oauth-protected-resource");
    expect(protectedResourceMetadataUrl("https://mcp.example.com/a/b/")).toBe("https://mcp.example.com/.well-known/oauth-protected-resource/a/b");
    expect(protectedResourceMetadataUrl("https://mcp.example.com:8443/mcp")).toBe("https://mcp.example.com:8443/.well-known/oauth-protected-resource/mcp");
  });

  it("serves it with CORS and a short cache", () => {
    const call = express();

    protectedResourceHandler({ resource: "https://mcp.example.com/mcp", authorizationServers: [ISSUER] })(undefined, call.res);

    expect(call.out.status).toBe(200);
    expect(call.out.headers["Access-Control-Allow-Origin"]).toBe("*");
    expect(call.out.headers["Cache-Control"]).toBe("public, max-age=300");
    expect(call.out.body).toMatchObject({ authorization_servers: [ISSUER] });
  });
});
