/**
 * Server side of Callisto Auth, for your Node backend: verify the access
 * tokens your users send (ES256, against the project's JWKS), require a trust
 * level per route, and describe an MCP server as an OAuth protected resource.
 *
 * Nothing here needs the secret key: tokens are checked with the public keys.
 * The decision "may this user do that?" stays with the server: check the
 * `trust` claim on the route that acts, never only in the browser.
 */
import { decodeUtf8Base64Url, decodeBase64Url } from "./base64url.js";
import { AuthTokenError } from "./errors.js";
import type { AccessTokenClaims } from "./types.js";

type Json = Record<string, unknown>;

interface SubtleLike {
  importKey(format: "jwk", key: Json, algorithm: Json, extractable: boolean, usages: string[]): Promise<unknown>;
  verify(algorithm: Json, key: unknown, signature: Uint8Array, data: Uint8Array): Promise<boolean>;
}

async function subtle(): Promise<SubtleLike> {
  const global = (globalThis as unknown as { crypto?: { subtle?: SubtleLike } }).crypto?.subtle;
  if (global) return global;
  // Node 18 has no global `crypto`; loaded lazily so a browser bundle never needs it.
  const { webcrypto } = await import("node:crypto");
  return webcrypto.subtle as unknown as SubtleLike;
}

export interface VerifierOptions {
  /** `https://auth.callistosignal.com/p/<ref>`: the `iss` of every token and the base of the JWKS. */
  issuer: string;
  /** Expected `aud`. Default: the project ref (last segment of the issuer). `false` skips the check (OAuth clients). */
  audience?: string | string[] | false;
  /** Default `<issuer>/.well-known/jwks.json`. */
  jwksUrl?: string;
  fetch?: typeof fetch;
  /** How long a JWKS is trusted, in ms, when the server sends no max-age. Default 300 000. */
  jwksTtlMs?: number;
  /** Seconds of clock difference tolerated on `exp` and `nbf`. Default 5. */
  clockToleranceSeconds?: number;
  /** An unknown `kid` refetches the JWKS at most this often, in ms. Default 30 000. */
  refetchCooldownMs?: number;
  now?: () => number;
}

interface CachedKey {
  jwk: Json;
  key?: unknown;
}

/** Verifies callisto-auth access tokens. One instance per project; it caches the JWKS. */
export class CallistoAuthVerifier {
  private readonly issuer: string;
  private readonly audience: string[] | null;
  private readonly jwksUrl: string;
  private readonly doFetch: typeof fetch;
  private readonly ttl: number;
  private readonly tolerance: number;
  private readonly cooldown: number;
  private readonly clock: () => number;
  private keys = new Map<string, CachedKey>();
  private fetchedAt = 0;
  private lastAttempt = 0;
  private inflight: Promise<void> | null = null;

  constructor(options: VerifierOptions) {
    this.issuer = options.issuer.replace(/\/+$/, "");
    const ref = this.issuer.split("/").pop() ?? "";
    this.audience = options.audience === false ? null : options.audience === undefined ? [ref] : [options.audience].flat();
    this.jwksUrl = options.jwksUrl ?? `${this.issuer}/.well-known/jwks.json`;
    this.doFetch = options.fetch ?? ((...args) => fetch(...args));
    this.ttl = options.jwksTtlMs ?? 300_000;
    this.tolerance = options.clockToleranceSeconds ?? 5;
    this.cooldown = options.refetchCooldownMs ?? 30_000;
    this.clock = options.now ?? (() => Date.now());
  }

  /** Verify a token and return its claims, or throw an {@link AuthTokenError}. */
  async verify(token: string): Promise<AccessTokenClaims> {
    const parts = token.split(".");
    if (parts.length !== 3 || parts.some((p) => p === "")) throw new AuthTokenError("malformed");

    let header: Json;
    let claims: AccessTokenClaims;
    try {
      header = JSON.parse(decodeUtf8Base64Url(parts[0])) as Json;
      claims = JSON.parse(decodeUtf8Base64Url(parts[1])) as AccessTokenClaims;
    } catch {
      throw new AuthTokenError("malformed");
    }
    // The algorithm is fixed, never read from the token: no "none", no HS256 with the public key.
    if (header.alg !== "ES256" || typeof header.kid !== "string" || header.kid === "") throw new AuthTokenError("unsupported_algorithm");

    const key = await this.keyFor(header.kid);
    let signature: Uint8Array;
    try {
      signature = decodeBase64Url(parts[2]);
    } catch {
      throw new AuthTokenError("malformed");
    }
    if (signature.length !== 64) throw new AuthTokenError("bad_signature");

    const ok = await (await subtle()).verify({ name: "ECDSA", hash: "SHA-256" }, key, signature, new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    if (!ok) throw new AuthTokenError("bad_signature");

    this.checkClaims(claims);
    return claims;
  }

  private checkClaims(claims: AccessTokenClaims): void {
    const now = Math.floor(this.clock() / 1000);
    if (claims.iss !== this.issuer) throw new AuthTokenError("wrong_issuer");
    if (this.audience && !this.audience.includes(claims.aud as string)) throw new AuthTokenError("wrong_audience");
    if (typeof claims.exp !== "number" || now >= claims.exp + this.tolerance) throw new AuthTokenError("expired");
    if (typeof claims.nbf === "number" && now + this.tolerance < claims.nbf) throw new AuthTokenError("not_yet_valid");
    if (typeof claims.sub !== "string" || claims.sub === "") throw new AuthTokenError("no_subject");
    if (typeof claims.trust !== "number") claims.trust = 0;
  }

  private async keyFor(kid: string): Promise<unknown> {
    if (this.clock() - this.fetchedAt > this.ttl) await this.refresh().catch(() => undefined);
    let entry = this.keys.get(kid);

    if (!entry && this.clock() - this.lastAttempt >= this.cooldown) {
      // A key we have not seen: the project rotated its keys. Look once, rate-limited.
      await this.refresh().catch(() => undefined);
      entry = this.keys.get(kid);
    }
    if (!entry) throw new AuthTokenError(this.keys.size === 0 ? "jwks_unavailable" : "unknown_key");

    if (!entry.key) {
      entry.key = await (await subtle()).importKey(
        "jwk",
        { kty: "EC", crv: "P-256", x: entry.jwk.x, y: entry.jwk.y, ext: true },
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["verify"],
      );
    }
    return entry.key;
  }

  private refresh(): Promise<void> {
    this.inflight ??= this.load().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async load(): Promise<void> {
    this.lastAttempt = this.clock();
    const response = await this.doFetch(this.jwksUrl, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new AuthTokenError("jwks_unavailable");
    const body = (await response.json()) as { keys?: Json[] };
    const next = new Map<string, CachedKey>();
    for (const jwk of body.keys ?? []) {
      if (jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.kid !== "string" || typeof jwk.x !== "string" || typeof jwk.y !== "string") continue;
      if (jwk.alg !== undefined && jwk.alg !== "ES256") continue;
      if (jwk.use !== undefined && jwk.use !== "sig") continue;
      // Keep an already imported key for an unchanged kid.
      next.set(jwk.kid, this.keys.get(jwk.kid) ?? { jwk });
    }
    if (next.size === 0) throw new AuthTokenError("jwks_unavailable");
    this.keys = next;
    this.fetchedAt = this.clock();
  }
}

/** The bearer token of an Authorization header, or null. */
export function bearerToken(header: string | string[] | undefined): string | null {
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) return null;
  const match = /^Bearer +([A-Za-z0-9._~+/-]+=*)$/i.exec(value.trim());
  return match ? match[1] : null;
}

/** Whether the token's space-separated `scope` claim holds every scope in `required`. */
export function hasScopes(claims: AccessTokenClaims, required: string[]): boolean {
  const granted = new Set(String(claims.scope ?? "").split(" ").filter(Boolean));
  return required.every((scope) => granted.has(scope));
}

/**
 * Verify the Authorization header of a request: the claims, or an
 * {@link AuthTokenError} (`missing` when there is no bearer token). Optionally
 * requires OAuth scopes (a token without a `scope` claim, such as a plain
 * sign-in token, has none).
 */
export async function verifyBearer(
  header: string | string[] | undefined,
  verifier: CallistoAuthVerifier,
  options: { scopes?: string[] } = {},
): Promise<AccessTokenClaims> {
  const token = bearerToken(header);
  if (!token) throw new AuthTokenError("missing");
  const claims = await verifier.verify(token);
  if (options.scopes?.length && !hasScopes(claims, options.scopes)) throw new AuthTokenError("insufficient_scope");
  return claims;
}

// ---- Express ----------------------------------------------------------------

/** The slice of an Express request and response the middleware touches. */
export interface RequestLike {
  headers: Record<string, string | string[] | undefined>;
  auth?: AccessTokenClaims;
}

export interface ResponseLike {
  status(code: number): ResponseLike;
  set(name: string, value: string): unknown;
  json(body: unknown): unknown;
}

export type NextLike = (error?: unknown) => void;

export interface MiddlewareOptions {
  /** Added to every 401 as `resource_metadata="..."`: where an MCP client finds the authorization server (RFC 9728). */
  resourceMetadataUrl?: string;
  /** OAuth scopes the token must carry. */
  scopes?: string[];
}

function challenge(parts: Record<string, string | undefined>): string {
  const fields = Object.entries(parts)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}="${String(v).replace(/["\\\r\n]/g, "")}"`);
  return fields.length ? `Bearer ${fields.join(", ")}` : "Bearer";
}

/**
 * Express middleware: the request must carry a valid access token whose
 * `trust` claim is at least `level` (0 to 3). On success `req.auth` holds the
 * claims. Otherwise:
 *
 *   - no or bad token: 401, `WWW-Authenticate: Bearer error="invalid_token"`
 *   - trust too low:   403, `{"error":"step_up_required","required":{"min_trust":N}}` and
 *                      `WWW-Authenticate: Bearer error="insufficient_user_authentication", acr_values="trust:N"`
 *                      (RFC 9470): the client runs the step-up, then retries.
 *   - JWKS unreachable and nothing cached: 503, fail closed.
 */
export function requireTrust(level: number, verifier: CallistoAuthVerifier, options: MiddlewareOptions = {}) {
  if (!Number.isInteger(level) || level < 0 || level > 3) {
    throw new RangeError("requireTrust: level must be an integer from 0 to 3");
  }

  return async (req: RequestLike, res: ResponseLike, next: NextLike): Promise<void> => {
    let claims: AccessTokenClaims;
    try {
      claims = await verifyBearer(req.headers.authorization, verifier, { scopes: options.scopes });
    } catch (error) {
      const reason = error instanceof AuthTokenError ? error.reason : "invalid_token";
      if (reason === "jwks_unavailable") {
        res.status(503).json({ error: "auth_unavailable" });
        return;
      }
      if (reason === "insufficient_scope") {
        res.set("WWW-Authenticate", challenge({ error: "insufficient_scope", scope: options.scopes?.join(" ") }));
        res.status(403).json({ error: "insufficient_scope" });
        return;
      }
      res.set(
        "WWW-Authenticate",
        challenge({ resource_metadata: options.resourceMetadataUrl, error: reason === "missing" ? undefined : "invalid_token" }),
      );
      res.status(401).json({ error: reason === "missing" ? "unauthorized" : "invalid_token" });
      return;
    }

    if ((claims.trust ?? 0) < level) {
      res.set("WWW-Authenticate", challenge({ error: "insufficient_user_authentication", acr_values: `trust:${level}` }));
      res.status(403).json({ error: "step_up_required", required: { min_trust: level } });
      return;
    }

    req.auth = claims;
    next();
  };
}

// ---- MCP: protected resource metadata (RFC 9728) ---------------------------

export interface ProtectedResourceOptions {
  /** The canonical URL of your MCP server (the protected resource), e.g. `https://mcp.example.com/mcp`. */
  resource: string;
  /** Issuers of the authorization servers: your project's `https://auth.callistosignal.com/p/<ref>`. */
  authorizationServers: string[];
  scopesSupported?: string[];
  resourceName?: string;
}

/** The RFC 9728 document an MCP client fetches to find the authorization server. */
export function protectedResourceMetadata(options: ProtectedResourceOptions): Json {
  return {
    resource: options.resource,
    authorization_servers: options.authorizationServers,
    bearer_methods_supported: ["header"],
    ...(options.scopesSupported ? { scopes_supported: options.scopesSupported } : {}),
    ...(options.resourceName ? { resource_name: options.resourceName } : {}),
  };
}

/**
 * Where RFC 9728 puts the metadata of `resource`: the well-known segment goes
 * between host and path, so `https://h/mcp` is `https://h/.well-known/oauth-protected-resource/mcp`.
 */
export function protectedResourceMetadataUrl(resource: string): string {
  const url = new URL(resource);
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
  return `${url.origin}/.well-known/oauth-protected-resource${path}`;
}

/** Express handler that serves the metadata; mount it at {@link protectedResourceMetadataUrl}'s path. */
export function protectedResourceHandler(options: ProtectedResourceOptions) {
  const body = protectedResourceMetadata(options);
  return (_req: unknown, res: ResponseLike): void => {
    res.set("Cache-Control", "public, max-age=300");
    res.set("Access-Control-Allow-Origin", "*");
    res.status(200).json(body);
  };
}

/** Verifier for a project, from its base URL and ref. */
export function createVerifier(options: { url: string; projectRef: string } & Omit<VerifierOptions, "issuer">): CallistoAuthVerifier {
  const { url, projectRef, ...rest } = options;
  return new CallistoAuthVerifier({ ...rest, issuer: `${url.replace(/\/+$/, "")}/p/${projectRef}` });
}
