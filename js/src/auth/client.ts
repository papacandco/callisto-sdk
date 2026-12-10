/**
 * Client side of Callisto Auth: for a browser or a mobile web view. It only
 * ever holds the project's PUBLISHABLE key (X-Callisto-Key); the secret key
 * belongs to your backend and is never used here.
 *
 * Every call carries the key. Browser routes that leave from an e-mailed link
 * or a social redirect carry the project ref as `?p=<ref>` instead, because
 * a browser navigation cannot send a header.
 */
import { decodeBase64Url } from "./base64url.js";
import { AuthApiError, AuthClientError } from "./errors.js";
import type {
  AuthEvent,
  AuthOrg,
  AuthorizeResult,
  AuthSession,
  AuthStorage,
  AuthTokensResponse,
  AuthUser,
  Passkey,
  SocialProvider,
  StepUpChallenge,
  StepUpMethod,
  StepUpRequirement,
} from "./types.js";
import { createCredential, getCredential, unwrapOptions } from "./webauthn.js";

type Json = Record<string, unknown>;

export interface CallistoAuthOptions {
  /** callisto-auth base URL, e.g. `https://auth.callistosignal.com` (no `/p/<ref>`). */
  url: string;
  /** The project reference (`auth_projects.ref`). */
  projectRef: string;
  /** The publishable key `apk_...`. Never the secret key. */
  publishableKey: string;
  /** Where the session lives. Default: in memory (lost on reload). Use {@link browserStorage} to keep it. */
  storage?: AuthStorage;
  /** Storage key. Default `callisto.auth.<projectRef>`. */
  storageKey?: string;
  /** Refresh the access token shortly before it expires. Default true. */
  autoRefresh?: boolean;
  /** Milliseconds before expiry at which a token counts as expired. Default 30 000. */
  expirySkewMs?: number;
  fetch?: typeof fetch;
  /** Clock, for tests. */
  now?: () => number;
}

export type AuthListener = (event: AuthEvent, session: AuthSession | null) => void;

/** In-memory storage: the default, and what a server render or a test gets. */
export function memoryStorage(): AuthStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

/** `window.localStorage` as an {@link AuthStorage}; falls back to memory where it is missing or blocked. */
export function browserStorage(): AuthStorage {
  try {
    const ls = (globalThis as { localStorage?: AuthStorage }).localStorage;
    if (ls) {
      ls.getItem("callisto.auth.probe");
      return ls;
    }
  } catch {
    // Blocked (private mode, sandboxed frame): memory only.
  }
  return memoryStorage();
}

export class CallistoAuth {
  readonly passkeys: PasskeysApi;
  readonly orgs: OrgsApi;
  readonly emailOtp: OtpApi;
  readonly phoneOtp: PhoneOtpApi;

  private readonly base: string;
  private readonly ref: string;
  private readonly key: string;
  private readonly storage: AuthStorage;
  private readonly storageKey: string;
  private readonly autoRefresh: boolean;
  private readonly skew: number;
  private readonly doFetch: typeof fetch;
  private readonly clock: () => number;
  private cached: AuthSession | null | undefined;
  private refreshing: Promise<AuthSession> | null = null;
  private readonly listeners = new Set<AuthListener>();

  constructor(options: CallistoAuthOptions) {
    if (!options.url || !options.projectRef || !options.publishableKey) {
      throw new AuthClientError("configuration", "Callisto Auth needs url, projectRef and publishableKey.");
    }
    if (/^sk_|^sec/i.test(options.publishableKey)) {
      throw new AuthClientError("configuration", "That looks like a secret key. A browser only gets the publishable key.");
    }
    this.base = options.url.replace(/\/+$/, "");
    this.ref = options.projectRef;
    this.key = options.publishableKey;
    this.storage = options.storage ?? memoryStorage();
    this.storageKey = options.storageKey ?? `callisto.auth.${options.projectRef}`;
    this.autoRefresh = options.autoRefresh ?? true;
    this.skew = options.expirySkewMs ?? 30_000;
    this.doFetch = options.fetch ?? ((...args) => fetch(...args));
    this.clock = options.now ?? (() => Date.now());

    this.passkeys = new PasskeysApi(this);
    this.orgs = new OrgsApi(this);
    this.emailOtp = new OtpApi(this, "/v1/email/otp");
    this.phoneOtp = new PhoneOtpApi(this);
  }

  // ---- session ------------------------------------------------------------

  /** The stored session, or null. Does not refresh. */
  async getSession(): Promise<AuthSession | null> {
    if (this.cached !== undefined) return this.cached;
    const raw = await this.storage.getItem(this.storageKey);
    let session: AuthSession | null = null;
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as AuthSession;
        if (typeof parsed.accessToken === "string" && typeof parsed.refreshToken === "string") session = parsed;
      } catch {
        session = null;
      }
    }
    this.cached = session;
    return session;
  }

  /**
   * A valid access token for your own API calls, refreshed (with rotation)
   * when it is about to expire; null when signed out.
   */
  async getAccessToken(): Promise<string | null> {
    let session = await this.getSession();
    if (!session) return null;
    if (this.autoRefresh && session.expiresAt - this.clock() <= this.skew) {
      session = await this.refresh();
    }
    return session.accessToken;
  }

  /**
   * Exchange the refresh token for new tokens. The refresh token rotates on
   * every use, so concurrent callers share ONE request: two parallel
   * refreshes would present the same token twice, which the server treats as
   * theft and answers by closing the whole session.
   */
  refresh(): Promise<AuthSession> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.runRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async runRefresh(): Promise<AuthSession> {
    const current = await this.getSession();
    if (!current) throw new AuthClientError("no_session", "Not signed in.");
    try {
      const tokens = await this.request<AuthTokensResponse>("POST", "/v1/token", {
        body: { grant_type: "refresh_token", refresh_token: current.refreshToken },
      });
      return await this.store(tokens, current.refreshToken, "refreshed");
    } catch (error) {
      if (error instanceof AuthApiError && (error.status === 401 || error.status === 403)) {
        await this.clear();
      }
      throw error;
    }
  }

  /** Subscribe to sign-in, refresh and sign-out. Returns the unsubscribe function. */
  onAuthStateChange(listener: AuthListener): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private emit(event: AuthEvent, session: AuthSession | null): void {
    for (const listener of this.listeners) {
      try {
        listener(event, session);
      } catch {
        // A listener must not break authentication.
      }
    }
  }

  /** @internal Store tokens from any sign-in route. */
  async store(tokens: AuthTokensResponse, keepRefresh = "", event: AuthEvent = "signed_in"): Promise<AuthSession> {
    const refreshToken = tokens.refresh_token || keepRefresh;
    if (!tokens.access_token || !refreshToken) {
      throw new AuthClientError("invalid_response", "The server answered without tokens.");
    }
    const session: AuthSession = {
      accessToken: tokens.access_token,
      refreshToken,
      tokenType: tokens.token_type || "bearer",
      expiresAt: this.clock() + Math.max(0, Number(tokens.expires_in) || 0) * 1000,
      userId: tokens.user_id,
    };
    this.cached = session;
    await this.storage.setItem(this.storageKey, JSON.stringify(session));
    this.emit(event, session);
    return session;
  }

  private async clear(): Promise<void> {
    const had = (await this.getSession()) !== null;
    this.cached = null;
    await this.storage.removeItem(this.storageKey);
    if (had) this.emit("signed_out", null);
  }

  // ---- sign-in methods ----------------------------------------------------

  signUp(input: { email: string; password: string; displayName?: string }): Promise<AuthSession> {
    return this.tokens("/v1/signup", { email: input.email, password: input.password, display_name: input.displayName });
  }

  signIn(input: { email: string; password: string }): Promise<AuthSession> {
    return this.tokens("/v1/signin", { email: input.email, password: input.password });
  }

  /** Close this session on the server and forget it here. Always forgets, even offline. */
  async signOut(): Promise<void> {
    const session = await this.getSession();
    try {
      if (session) await this.request("POST", "/v1/logout", { body: { refresh_token: session.refreshToken } });
    } finally {
      await this.clear();
    }
  }

  /** Mail a one-click sign-in link; `redirectTo` must be one of the project's redirect URLs. */
  async signInWithMagicLink(input: { email: string; redirectTo: string }): Promise<void> {
    await this.request("POST", "/v1/magic-link", { body: { email: input.email, redirect_to: input.redirectTo } });
  }

  /**
   * The URL that starts a social sign-in. It carries `?p=<ref>` because a
   * browser navigation sends no header; `redirectTo` must be a registered
   * redirect URL. The tokens come back in the URL fragment: pass it to
   * {@link sessionFromUrl}.
   */
  socialUrl(provider: SocialProvider, redirectTo: string): string {
    const query = new URLSearchParams({ p: this.ref, redirect_to: redirectTo });
    return `${this.base}/v1/oauth/${encodeURIComponent(provider)}/authorize?${query.toString()}`;
  }

  /** Send the browser to the provider. */
  signInWithSocial(provider: SocialProvider, redirectTo: string): void {
    const location = (globalThis as { location?: { assign(url: string): void } }).location;
    if (!location) throw new AuthClientError("no_browser", "signInWithSocial needs a browser; use socialUrl().");
    location.assign(this.socialUrl(provider, redirectTo));
  }

  /**
   * Read the tokens a magic link or a social sign-in left in the URL
   * fragment (`#access_token=...`), store them and return the session.
   * Returns null when the fragment holds no tokens. Throws an
   * {@link AuthApiError} when it holds an `error`. Clear the fragment after.
   */
  async sessionFromUrl(urlOrFragment?: string): Promise<AuthSession | null> {
    const source = urlOrFragment ?? (globalThis as { location?: { href: string } }).location?.href ?? "";
    const hash = source.includes("#") ? source.slice(source.indexOf("#") + 1) : source.replace(/^#/, "");
    const params = new URLSearchParams(hash);
    const error = params.get("error");
    if (error) throw new AuthApiError(400, error, { error });
    const access = params.get("access_token");
    const refresh = params.get("refresh_token");
    if (!access || !refresh) return null;
    const claims = decodeClaims(access);
    return this.store({
      access_token: access,
      refresh_token: refresh,
      token_type: params.get("token_type") || "bearer",
      expires_in: Number(params.get("expires_in")) || 0,
      user_id: typeof claims?.sub === "string" ? claims.sub : "",
    });
  }

  /** Start a password recovery e-mail. Always resolves: the server never says whether the address exists. */
  async recover(input: { email: string; redirectTo?: string }): Promise<void> {
    await this.request("POST", "/v1/recover", { body: { email: input.email, redirect_to: input.redirectTo } });
  }

  async recoverConfirm(input: { token: string; password: string }): Promise<void> {
    await this.request("POST", "/v1/recover/confirm", { body: input });
  }

  async getUser(): Promise<AuthUser> {
    return this.request<AuthUser>("GET", "/v1/user", { auth: true });
  }

  async updateUser(patch: { displayName?: string; userMetadata?: Record<string, unknown> }): Promise<AuthUser> {
    return this.request<AuthUser>("PATCH", "/v1/user", {
      auth: true,
      body: { display_name: patch.displayName, user_metadata: patch.userMetadata },
    });
  }

  // ---- policies and step-up ----------------------------------------------

  /**
   * Ask whether the signed-in user may do `action` now. The decision is the
   * server's (a policy of the project, see the dashboard), never computed in
   * the browser; your own backend must ask again before it acts.
   */
  async authorize(action: string): Promise<AuthorizeResult> {
    return this.request<AuthorizeResult>("POST", "/v1/authorize", { auth: true, body: { action } });
  }

  /**
   * `{ ok: true }` when the action is allowed, otherwise the requirement and a
   * {@link StepUpFlow} that raises the session's trust:
   *
   *   const r = await auth.require("withdraw");
   *   if (!r.ok) { await r.stepUp.startOtp(); await r.stepUp.verifyOtp(code); }
   */
  async require(action: string): Promise<{ ok: true } | { ok: false; required: StepUpRequirement; stepUp: StepUpFlow }> {
    const result = await this.authorize(action);
    if (result.decision === "ok") return { ok: true };
    return { ok: false, required: result.required, stepUp: new StepUpFlow(this, action, result.required) };
  }

  // ---- other checks -------------------------------------------------------

  /** Ask for a SIM swap check on the user's number (a paid check; 503 `provider_unavailable` until the project's operator is connected). */
  async simSwap(): Promise<{ result: "ok" | "flagged" | "unknown" }> {
    return this.request("POST", "/v1/risk/sim-swap", { auth: true, body: {} });
  }

  /** KYC tier 1: the name must match the mobile-money holder of the user's number. */
  async verifyMomoName(input: { fullName: string }): Promise<{ tier: number }> {
    return this.request("POST", "/v1/kyc/momo-name", { auth: true, body: { full_name: input.fullName } });
  }

  /** Verify a number with the operator, no code: returns where to send the browser. */
  async startNumberVerification(input: { phone: string }): Promise<{ redirectUrl: string }> {
    const out = await this.request<{ redirect_url: string }>("POST", "/v1/number-verify/start", { body: { phone: input.phone } });
    return { redirectUrl: out.redirect_url };
  }

  // ---- plumbing -----------------------------------------------------------

  /** @internal */
  async tokens(path: string, body: Json, auth = false): Promise<AuthSession> {
    const out = await this.request<AuthTokensResponse>("POST", path, { body, auth });
    // A step-up or an organization switch reissues the access token only: the refresh token stays.
    return this.store(out, (await this.getSession())?.refreshToken ?? "");
  }

  /**
   * @internal One HTTP call. `auth: true` sends the access token (refreshed
   * if needed) and retries once after a 401 with a forced refresh.
   */
  async request<T = Json>(method: string, path: string, options: { body?: unknown; auth?: boolean } = {}): Promise<T> {
    let retried = false;
    for (;;) {
      const headers: Record<string, string> = { "X-Callisto-Key": this.key, Accept: "application/json" };
      if (options.body !== undefined) headers["Content-Type"] = "application/json";
      if (options.auth) {
        const token = await this.getAccessToken();
        if (!token) throw new AuthClientError("no_session", "Not signed in.");
        headers.Authorization = `Bearer ${token}`;
      }

      let response: Response;
      try {
        response = await this.doFetch(this.base + path, {
          method,
          headers,
          body: options.body === undefined ? undefined : JSON.stringify(stripUndefined(options.body)),
        });
      } catch (cause) {
        throw new AuthClientError("network", "Could not reach Callisto Auth.", cause);
      }

      if (response.status === 401 && options.auth && !retried && this.autoRefresh && (await this.getSession())) {
        retried = true;
        await this.refresh();
        continue;
      }

      const text = await response.text();
      let parsed: unknown = {};
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = {};
        }
      }
      if (!response.ok) {
        const body = (typeof parsed === "object" && parsed !== null ? parsed : {}) as Json;
        const retryAfter = Number(response.headers.get("retry-after"));
        throw new AuthApiError(
          response.status,
          typeof body.error === "string" ? body.error : "unknown_error",
          body,
          Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
        );
      }
      return parsed as T;
    }
  }
}

function stripUndefined(value: unknown): unknown {
  if (Array.isArray(value) || typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value as Json).filter(([, v]) => v !== undefined));
}

/** The claims of a JWT, WITHOUT verifying it: for display and expiry only. */
export function decodeClaims(jwt: string): Json | null {
  const part = jwt.split(".")[1];
  if (!part) return null;
  try {
    return JSON.parse(new TextDecoder().decode(decodeBase64Url(part))) as Json;
  } catch {
    return null;
  }
}

// ---- code sign-in -----------------------------------------------------------

export class OtpApi {
  constructor(
    protected readonly auth: CallistoAuth,
    protected readonly prefix: string,
  ) {}

  /** Send a code. Keep the returned `challengeId` for {@link verify}. */
  async start(input: Json): Promise<{ challengeId: string; channel: string; expiresIn: number }> {
    const out = await this.auth.request<{ challenge_id: string; channel: string; expires_in: number }>("POST", `${this.prefix}/start`, { body: input });
    return { challengeId: out.challenge_id, channel: out.channel, expiresIn: out.expires_in };
  }

  verify(input: { challengeId: string; code: string }): Promise<AuthSession> {
    return this.auth.tokens(`${this.prefix}/verify`, { challenge_id: input.challengeId, code: input.code });
  }
}

export class PhoneOtpApi extends OtpApi {
  constructor(auth: CallistoAuth) {
    super(auth, "/v1/otp");
  }

  /** `channel`: `sms` or `whatsapp`; leave it out to let the project choose. */
  override start(input: { phone: string; country?: string; channel?: "sms" | "whatsapp" }): ReturnType<OtpApi["start"]> {
    return super.start({ phone: input.phone, country: input.country, channel: input.channel });
  }
}

// ---- passkeys ---------------------------------------------------------------

export class PasskeysApi {
  constructor(private readonly auth: CallistoAuth) {}

  /** Register a passkey for the signed-in user. */
  async register(input: { name?: string } = {}): Promise<void> {
    const begin = await this.auth.request<Json>("POST", "/v1/passkeys/register/begin", { auth: true, body: { name: input.name } });
    const credential = await createCredential(unwrapOptions(begin));
    await this.auth.request("POST", "/v1/passkeys/register/finish", {
      auth: true,
      body: { challenge_id: begin.challenge_id, name: input.name, credential },
    });
  }

  /** Sign in with a passkey. Give an email or phone to narrow the choice, or none for a discoverable one. */
  async signIn(input: { email?: string; phone?: string } = {}): Promise<AuthSession> {
    const begin = await this.auth.request<Json>("POST", "/v1/passkeys/login/begin", { body: { email: input.email, phone: input.phone } });
    const credential = await getCredential(unwrapOptions(begin));
    return this.auth.tokens("/v1/passkeys/login/finish", { challenge_id: begin.challenge_id as string | undefined, credential });
  }

  async list(): Promise<Passkey[]> {
    const out = await this.auth.request<Json | Passkey[]>("GET", "/v1/passkeys", { auth: true });
    return Array.isArray(out) ? out : ((out.passkeys as Passkey[] | undefined) ?? []);
  }

  async remove(id: string): Promise<void> {
    await this.auth.request("DELETE", `/v1/passkeys/${encodeURIComponent(id)}`, { auth: true });
  }
}

// ---- organizations ----------------------------------------------------------

export class OrgsApi {
  constructor(private readonly auth: CallistoAuth) {}

  create(input: { name: string; slug?: string }): Promise<AuthOrg> {
    return this.auth.request<AuthOrg>("POST", "/v1/orgs", { auth: true, body: input });
  }

  async list(): Promise<AuthOrg[]> {
    const out = await this.auth.request<Json | AuthOrg[]>("GET", "/v1/orgs", { auth: true });
    return Array.isArray(out) ? out : ((out.orgs as AuthOrg[] | undefined) ?? []);
  }

  /** Make `orgId` the active organization: new tokens carry `org_id` and `org_role`. */
  async switch(orgId: string): Promise<AuthSession> {
    return this.auth.tokens(`/v1/orgs/${encodeURIComponent(orgId)}/switch`, {}, true);
  }

  async invite(orgId: string, input: { target: string; channel: "email" | "sms" | "whatsapp"; role: "admin" | "member" }): Promise<void> {
    await this.auth.request("POST", `/v1/orgs/${encodeURIComponent(orgId)}/invitations`, { auth: true, body: input });
  }

  async acceptInvitation(token: string): Promise<void> {
    await this.auth.request("POST", "/v1/invitations/accept", { auth: true, body: { token } });
  }

  async removeMember(orgId: string, userId: string): Promise<void> {
    await this.auth.request("DELETE", `/v1/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}`, { auth: true });
  }
}

// ---- step-up ----------------------------------------------------------------

/** The way up from "not trusted enough" to the level a policy asks for. */
export class StepUpFlow {
  private challengeId: string | undefined;

  constructor(
    private readonly auth: CallistoAuth,
    readonly action: string,
    readonly required: StepUpRequirement,
  ) {}

  /** The factors the policy accepts; empty means any the user has. */
  get methods(): StepUpMethod[] {
    return this.required.methods ?? [];
  }

  /** Send a code to the user's own verified phone or e-mail. */
  async startOtp(): Promise<StepUpChallenge> {
    const out = await this.auth.request<{ methods?: StepUpMethod[]; challenge_id?: string }>("POST", "/v1/step-up/start", {
      auth: true,
      body: { action: this.action, method: "otp" },
    });
    this.challengeId = out.challenge_id;
    return { methods: out.methods ?? [], challengeId: out.challenge_id };
  }

  async verifyOtp(code: string): Promise<AuthSession> {
    if (!this.challengeId) throw new AuthClientError("step_up_not_started", "Call startOtp() first.");
    return this.auth.tokens("/v1/step-up/verify", { method: "otp", challenge_id: this.challengeId, code }, true);
  }

  /** Ask the browser for a passkey and send the assertion. */
  async verifyPasskey(): Promise<AuthSession> {
    const start = await this.auth.request<Json>("POST", "/v1/step-up/start", { auth: true, body: { action: this.action, method: "passkey" } });
    const credential = await getCredential(unwrapOptions(start));
    return this.auth.tokens("/v1/step-up/verify", { method: "passkey", challenge_id: start.challenge_id as string | undefined, credential }, true);
  }
}
