import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthApiError, AuthClientError, CallistoAuth, memoryStorage } from "../../src/auth/index.js";
import { encodeBase64Url, encodeUtf8Base64Url } from "../../src/auth/base64url.js";
import { REF, URL_BASE, scripted, tokens } from "./helpers.js";

const KEY = "apk_0123456789abcdef0123456789abcdef";

function make(fetchImpl: typeof fetch, over: Record<string, unknown> = {}) {
  let now = 1_000_000;
  const auth = new CallistoAuth({ url: URL_BASE + "/", projectRef: REF, publishableKey: KEY, fetch: fetchImpl, now: () => now, ...over });
  return { auth, tick: (ms: number) => (now += ms) };
}

afterEach(() => vi.unstubAllGlobals());

describe("configuration", () => {
  it("needs the three settings and refuses a secret key", () => {
    const f = scripted([]).fetch;
    expect(() => new CallistoAuth({ url: "", projectRef: REF, publishableKey: KEY, fetch: f })).toThrow(AuthClientError);
    expect(() => new CallistoAuth({ url: URL_BASE, projectRef: "", publishableKey: KEY, fetch: f })).toThrow(AuthClientError);
    expect(() => new CallistoAuth({ url: URL_BASE, projectRef: REF, publishableKey: "sk_live_secret", fetch: f })).toThrow(/secret key/);
  });
});

describe("password sign-in", () => {
  it("sends the publishable key, stores the session and announces it", async () => {
    const { fetch, calls } = scripted([{ json: tokens() }]);
    const { auth } = make(fetch);
    const seen: string[] = [];
    auth.onAuthStateChange((event) => seen.push(event));

    const session = await auth.signIn({ email: "awa@example.com", password: "pw" });

    expect(calls[0].url).toBe(`${URL_BASE}/v1/signin`);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].headers["x-callisto-key"]).toBe(KEY);
    expect(calls[0].headers.authorization).toBeUndefined();
    expect(calls[0].body).toEqual({ email: "awa@example.com", password: "pw" });
    expect(session).toMatchObject({ accessToken: "access-1", refreshToken: "refresh-1", userId: "11111111-1111-4111-8111-111111111111", expiresAt: 1_000_000 + 900_000 });
    expect(await auth.getSession()).toEqual(session);
    expect(seen).toEqual(["signed_in"]);
  });

  it("sends the display name as display_name and drops undefined fields", async () => {
    const { fetch, calls } = scripted([{ status: 201, json: tokens() }]);

    await make(fetch).auth.signUp({ email: "a@b.co", password: "pw", displayName: "Awa" });

    expect(calls[0].url).toBe(`${URL_BASE}/v1/signup`);
    expect(calls[0].body).toEqual({ email: "a@b.co", password: "pw", display_name: "Awa" });
    const { fetch: f2, calls: c2 } = scripted([{ status: 201, json: tokens() }]);
    await make(f2).auth.signUp({ email: "a@b.co", password: "pw" });
    expect(c2[0].body).toEqual({ email: "a@b.co", password: "pw" });
  });

  it("raises an AuthApiError with the server's code, extras and Retry-After", async () => {
    const { fetch } = scripted([{ status: 429, json: { error: "otp_refused", reason: "rate_phone" }, headers: { "retry-after": "42" } }]);

    const error = await make(fetch).auth.phoneOtp.start({ phone: "+2250707070707" }).catch((e) => e);

    expect(error).toBeInstanceOf(AuthApiError);
    expect(error).toMatchObject({ status: 429, code: "otp_refused", retryAfter: 42 });
    expect(error.body.reason).toBe("rate_phone");
  });

  it("raises an AuthClientError when the network fails", async () => {
    const { fetch } = scripted([new TypeError("fetch failed")]);

    await expect(make(fetch).auth.signIn({ email: "a@b.co", password: "x" })).rejects.toMatchObject({ code: "network" });
  });
});

describe("codes", () => {
  it("email OTP: start then verify with the challenge id", async () => {
    const { fetch, calls } = scripted([{ json: { challenge_id: "c1", channel: "email", expires_in: 300 } }, { json: tokens() }]);
    const { auth } = make(fetch);

    const started = await auth.emailOtp.start({ email: "a@b.co" });
    await auth.emailOtp.verify({ challengeId: started.challengeId, code: "123456" });

    expect(started).toEqual({ challengeId: "c1", channel: "email", expiresIn: 300 });
    expect(calls.map((c) => c.url)).toEqual([`${URL_BASE}/v1/email/otp/start`, `${URL_BASE}/v1/email/otp/verify`]);
    expect(calls[1].body).toEqual({ challenge_id: "c1", code: "123456" });
  });

  it("phone OTP: channel and country are optional", async () => {
    const { fetch, calls } = scripted([{ json: { challenge_id: "c2", channel: "whatsapp", expires_in: 300 } }, { json: tokens() }]);
    const { auth } = make(fetch);

    await auth.phoneOtp.start({ phone: "+2250707070707", channel: "whatsapp" });
    await auth.phoneOtp.verify({ challengeId: "c2", code: "654321" });

    expect(calls[0].url).toBe(`${URL_BASE}/v1/otp/start`);
    expect(calls[0].body).toEqual({ phone: "+2250707070707", channel: "whatsapp" });
    expect(calls[1].url).toBe(`${URL_BASE}/v1/otp/verify`);
  });
});

describe("magic link and social sign-in carry the project ref", () => {
  it("asks for a magic link with the redirect", async () => {
    const { fetch, calls } = scripted([{ status: 202, json: { status: "sent" } }]);

    await make(fetch).auth.signInWithMagicLink({ email: "a@b.co", redirectTo: "https://app.example.com/cb" });

    expect(calls[0].body).toEqual({ email: "a@b.co", redirect_to: "https://app.example.com/cb" });
  });

  it("builds the social URL with ?p=<ref> and an encoded redirect", () => {
    const url = make(scripted([]).fetch).auth.socialUrl("google", "https://app.example.com/cb?x=1&y=2");
    const parsed = new URL(url);

    expect(parsed.origin + parsed.pathname).toBe(`${URL_BASE}/v1/oauth/google/authorize`);
    expect(parsed.searchParams.get("p")).toBe(REF);
    expect(parsed.searchParams.get("redirect_to")).toBe("https://app.example.com/cb?x=1&y=2");
  });

  it("signInWithSocial navigates the browser, and refuses outside one", () => {
    const { auth } = make(scripted([]).fetch);
    expect(() => auth.signInWithSocial("github", "https://app.example.com/cb")).toThrow(/browser/);

    const assign = vi.fn();
    vi.stubGlobal("location", { assign });
    auth.signInWithSocial("github", "https://app.example.com/cb");
    expect(assign).toHaveBeenCalledWith(expect.stringContaining(`p=${REF}`));
  });

  it("reads the tokens of the URL fragment, an error, or nothing", async () => {
    const { auth } = make(scripted([]).fetch);
    const payload = encodeUtf8Base64Url(JSON.stringify({ sub: "22222222-2222-4222-8222-222222222222" }));
    const jwt = `h.${payload}.s`;

    expect(await auth.sessionFromUrl("https://app.example.com/cb")).toBeNull();
    expect(await auth.sessionFromUrl("https://app.example.com/cb#foo=bar")).toBeNull();
    await expect(auth.sessionFromUrl("https://app.example.com/cb#error=access_denied")).rejects.toMatchObject({ code: "access_denied" });

    const session = await auth.sessionFromUrl(`https://app.example.com/cb#access_token=${jwt}&refresh_token=r1&expires_in=900&token_type=bearer`);
    expect(session).toMatchObject({ accessToken: jwt, refreshToken: "r1", userId: "22222222-2222-4222-8222-222222222222" });
  });
});

describe("refresh with rotation", () => {
  it("refreshes a token about to expire and keeps the rotated refresh token", async () => {
    const { fetch, calls } = scripted([{ json: tokens() }, { json: tokens({ access_token: "access-2", refresh_token: "refresh-2" }) }]);
    const { auth, tick } = make(fetch);
    await auth.signIn({ email: "a@b.co", password: "x" });

    expect(await auth.getAccessToken()).toBe("access-1");
    tick(880_000);
    expect(await auth.getAccessToken()).toBe("access-2");

    expect(calls[1].url).toBe(`${URL_BASE}/v1/token`);
    expect(calls[1].body).toEqual({ grant_type: "refresh_token", refresh_token: "refresh-1" });
    expect((await auth.getSession())?.refreshToken).toBe("refresh-2");
  });

  it("shares ONE request between concurrent callers: a rotated token used twice is theft", async () => {
    const { fetch, calls } = scripted([{ json: tokens() }, { json: tokens({ access_token: "access-2", refresh_token: "refresh-2" }) }]);
    const { auth, tick } = make(fetch);
    await auth.signIn({ email: "a@b.co", password: "x" });
    tick(890_000);

    const all = await Promise.all([auth.getAccessToken(), auth.getAccessToken(), auth.getAccessToken(), auth.refresh()]);

    expect(all).toEqual(["access-2", "access-2", "access-2", expect.objectContaining({ accessToken: "access-2" })]);
    expect(calls.filter((c) => c.url.endsWith("/v1/token"))).toHaveLength(1);
  });

  it("forgets the session when the server refuses the refresh token", async () => {
    const { fetch } = scripted([{ json: tokens() }, { status: 401, json: { error: "invalid_grant" } }]);
    const { auth, tick } = make(fetch);
    const seen: string[] = [];
    await auth.signIn({ email: "a@b.co", password: "x" });
    auth.onAuthStateChange((event) => seen.push(event));
    tick(890_000);

    await expect(auth.getAccessToken()).rejects.toMatchObject({ code: "invalid_grant" });

    expect(await auth.getSession()).toBeNull();
    expect(seen).toEqual(["signed_out"]);
  });

  it("keeps the session on a server error: a retry may work", async () => {
    const { fetch } = scripted([{ json: tokens() }, { status: 503, json: { error: "unavailable" } }]);
    const { auth, tick } = make(fetch);
    await auth.signIn({ email: "a@b.co", password: "x" });
    tick(890_000);

    await expect(auth.getAccessToken()).rejects.toMatchObject({ status: 503 });
    expect(await auth.getSession()).not.toBeNull();
  });

  it("an authenticated call that gets a 401 refreshes once and retries once", async () => {
    const { fetch, calls } = scripted([
      { json: tokens() },
      { status: 401, json: { error: "invalid_token" } },
      { json: tokens({ access_token: "access-2", refresh_token: "refresh-2" }) },
      { json: { id: "u1", email: "a@b.co" } },
    ]);
    const { auth } = make(fetch);
    await auth.signIn({ email: "a@b.co", password: "x" });

    const user = await auth.getUser();

    expect(user.email).toBe("a@b.co");
    expect(calls.map((c) => c.url.replace(URL_BASE, ""))).toEqual(["/v1/signin", "/v1/user", "/v1/token", "/v1/user"]);
    expect(calls[1].headers.authorization).toBe("Bearer access-1");
    expect(calls[3].headers.authorization).toBe("Bearer access-2");
  });

  it("a second 401 is an error, not a loop", async () => {
    const { fetch, calls } = scripted((call) => {
      if (call.url.endsWith("/v1/signin")) return { json: tokens() };
      if (call.url.endsWith("/v1/token")) return { json: tokens({ access_token: "access-2", refresh_token: "refresh-2" }) };
      return { status: 401, json: { error: "invalid_token" } };
    });
    const { auth } = make(fetch);
    await auth.signIn({ email: "a@b.co", password: "x" });

    await expect(auth.getUser()).rejects.toMatchObject({ status: 401 });
    expect(calls.filter((c) => c.url.endsWith("/v1/user"))).toHaveLength(2);
  });

  it("an authenticated call without a session fails before any request", async () => {
    const { fetch, calls } = scripted([]);

    await expect(make(fetch).auth.getUser()).rejects.toMatchObject({ code: "no_session" });
    expect(calls).toHaveLength(0);
  });
});

describe("sign-out and storage", () => {
  it("closes the session on the server and forgets it, even when the server is down", async () => {
    const { fetch, calls } = scripted([{ json: tokens() }, new TypeError("offline")]);
    const { auth } = make(fetch);
    await auth.signIn({ email: "a@b.co", password: "x" });

    await expect(auth.signOut()).rejects.toMatchObject({ code: "network" });

    expect(calls[1].url).toBe(`${URL_BASE}/v1/logout`);
    expect(calls[1].body).toEqual({ refresh_token: "refresh-1" });
    expect(await auth.getSession()).toBeNull();
  });

  it("persists in the given storage under a per-project key and reloads from it", async () => {
    const storage = memoryStorage();
    const first = make(scripted([{ json: tokens() }]).fetch, { storage });
    await first.auth.signIn({ email: "a@b.co", password: "x" });

    expect(await storage.getItem(`callisto.auth.${REF}`)).toContain("refresh-1");
    const second = make(scripted([]).fetch, { storage });
    expect((await second.auth.getSession())?.refreshToken).toBe("refresh-1");
  });

  it("ignores a corrupted stored session", async () => {
    const storage = memoryStorage();
    await storage.setItem(`callisto.auth.${REF}`, "{not json");

    expect(await make(scripted([]).fetch, { storage }).auth.getSession()).toBeNull();
  });
});

describe("policies and step-up", () => {
  it("require(): ok when the server allows", async () => {
    const { fetch, calls } = scripted([{ json: tokens() }, { json: { decision: "ok" } }]);
    const { auth } = make(fetch);
    await auth.signIn({ email: "a@b.co", password: "x" });

    expect(await auth.require("view_balance")).toEqual({ ok: true });
    expect(calls[1].url).toBe(`${URL_BASE}/v1/authorize`);
    expect(calls[1].body).toEqual({ action: "view_balance" });
  });

  it("require(): a step-up result runs through an OTP and keeps the refresh token", async () => {
    const required = { min_trust: 2, methods: ["otp", "passkey"], max_age_seconds: 300 };
    const { fetch, calls } = scripted([
      { json: tokens() },
      { json: { decision: "step_up", required } },
      { json: { methods: ["otp"], challenge_id: "c9" } },
      { json: { access_token: "access-3", token_type: "bearer", expires_in: 900, user_id: "11111111-1111-4111-8111-111111111111" } },
    ]);
    const { auth } = make(fetch);
    await auth.signIn({ email: "a@b.co", password: "x" });

    const result = await auth.require("change_pin");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.required).toEqual(required);
    expect(result.stepUp.methods).toEqual(["otp", "passkey"]);
    await expect(result.stepUp.verifyOtp("123456")).rejects.toMatchObject({ code: "step_up_not_started" });

    await result.stepUp.startOtp();
    const session = await result.stepUp.verifyOtp("123456");

    expect(calls[2].body).toEqual({ action: "change_pin", method: "otp" });
    expect(calls[3].url).toBe(`${URL_BASE}/v1/step-up/verify`);
    expect(calls[3].body).toEqual({ method: "otp", challenge_id: "c9", code: "123456" });
    expect(calls[3].headers.authorization).toBe("Bearer access-1");
    expect(session).toMatchObject({ accessToken: "access-3", refreshToken: "refresh-1" });
  });
});

describe("organizations", () => {
  it("switch() stores the reissued tokens and encodes the id in the path", async () => {
    const { fetch, calls } = scripted([{ json: tokens() }, { json: { access_token: "access-org", token_type: "bearer", expires_in: 900, user_id: "u" } }]);
    const { auth } = make(fetch);
    await auth.signIn({ email: "a@b.co", password: "x" });

    const session = await auth.orgs.switch("org/../id");

    expect(calls[1].url).toBe(`${URL_BASE}/v1/orgs/org%2F..%2Fid/switch`);
    expect(session.accessToken).toBe("access-org");
    expect(session.refreshToken).toBe("refresh-1");
  });

  it("invites, lists (array or wrapped) and removes a member", async () => {
    const { fetch, calls } = scripted([
      { json: tokens() },
      { status: 201, json: {} },
      { json: { orgs: [{ id: "o1", name: "Acme" }] } },
      { json: [{ id: "o2", name: "Beta" }] },
      { status: 204 },
    ]);
    const { auth } = make(fetch);
    await auth.signIn({ email: "a@b.co", password: "x" });

    await auth.orgs.invite("o1", { target: "x@y.co", channel: "email", role: "member" });
    expect(await auth.orgs.list()).toEqual([{ id: "o1", name: "Acme" }]);
    expect(await auth.orgs.list()).toEqual([{ id: "o2", name: "Beta" }]);
    await auth.orgs.removeMember("o1", "u1");

    expect(calls[1].url).toBe(`${URL_BASE}/v1/orgs/o1/invitations`);
    expect(calls[4]).toMatchObject({ method: "DELETE", url: `${URL_BASE}/v1/orgs/o1/members/u1` });
  });
});

describe("passkeys", () => {
  function stubBrowser(over: { create?: () => unknown; get?: () => unknown } = {}) {
    const credential = (extra: Record<string, unknown>) => ({
      id: "cred-id",
      rawId: Uint8Array.from([1, 2, 3]).buffer,
      type: "public-key",
      authenticatorAttachment: "platform",
      getClientExtensionResults: () => ({}),
      response: { clientDataJSON: Uint8Array.from([9, 9]).buffer, ...extra },
    });
    const create = vi.fn(async () => over.create?.() ?? credential({ attestationObject: Uint8Array.from([7, 7, 7]).buffer, getTransports: () => ["internal"] }));
    const get = vi.fn(async () => over.get?.() ?? credential({ authenticatorData: Uint8Array.from([5]).buffer, signature: Uint8Array.from([6]).buffer, userHandle: Uint8Array.from([8]).buffer }));
    vi.stubGlobal("navigator", { credentials: { create, get } });
    vi.stubGlobal("PublicKeyCredential", class {});
    return { create, get };
  }

  const challenge = encodeBase64Url(Uint8Array.from([1, 2, 3, 4]));

  it("register(): converts the options for the browser and the credential back to base64url JSON", async () => {
    const browser = stubBrowser();
    const options = { publicKey: { challenge, rp: { id: "example.com", name: "Shop" }, user: { id: encodeBase64Url(Uint8Array.from([42])), name: "awa", displayName: "Awa" }, excludeCredentials: [{ type: "public-key", id: encodeBase64Url(Uint8Array.from([5])) }] }, challenge_id: "w1" };
    const { fetch, calls } = scripted([{ json: tokens() }, { json: options }, { status: 201, json: {} }]);
    const { auth } = make(fetch);
    await auth.signIn({ email: "a@b.co", password: "x" });

    await auth.passkeys.register({ name: "Pixel" });

    const passed = (browser.create.mock.calls[0] as unknown as [{ publicKey: { challenge: ArrayBuffer; user: { id: ArrayBuffer }; excludeCredentials: Array<{ id: ArrayBuffer }> } }])[0].publicKey;
    expect(Array.from(new Uint8Array(passed.challenge))).toEqual([1, 2, 3, 4]);
    expect(Array.from(new Uint8Array(passed.user.id))).toEqual([42]);
    expect(Array.from(new Uint8Array(passed.excludeCredentials[0].id))).toEqual([5]);

    expect(calls[1].url).toBe(`${URL_BASE}/v1/passkeys/register/begin`);
    expect(calls[2].url).toBe(`${URL_BASE}/v1/passkeys/register/finish`);
    expect(calls[2].body).toEqual({
      challenge_id: "w1",
      name: "Pixel",
      credential: {
        id: "cred-id",
        rawId: encodeBase64Url(Uint8Array.from([1, 2, 3])),
        type: "public-key",
        authenticatorAttachment: "platform",
        clientExtensionResults: {},
        response: { clientDataJSON: encodeBase64Url(Uint8Array.from([9, 9])), attestationObject: encodeBase64Url(Uint8Array.from([7, 7, 7])), transports: ["internal"] },
      },
    });
  });

  it("signIn(): public begin, assertion, then the session", async () => {
    const browser = stubBrowser();
    const { fetch, calls } = scripted([
      { json: { publicKey: { challenge, allowCredentials: [{ type: "public-key", id: encodeBase64Url(Uint8Array.from([5])) }] }, challenge_id: "w2" } },
      { json: tokens() },
    ]);
    const { auth } = make(fetch);

    const session = await auth.passkeys.signIn({ email: "a@b.co" });

    expect(calls[0].url).toBe(`${URL_BASE}/v1/passkeys/login/begin`);
    expect(calls[0].headers.authorization).toBeUndefined();
    expect(calls[0].body).toEqual({ email: "a@b.co" });
    expect(browser.get).toHaveBeenCalledTimes(1);
    expect(calls[1].body).toMatchObject({ challenge_id: "w2", credential: { response: { signature: encodeBase64Url(Uint8Array.from([6])), userHandle: encodeBase64Url(Uint8Array.from([8])) } } });
    expect(session.accessToken).toBe("access-1");
  });

  it("maps a refusal in the browser to passkey_cancelled and a missing API to passkeys_unsupported", async () => {
    stubBrowser({
      get: () => {
        throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
      },
    });
    const first = scripted([{ json: { publicKey: { challenge } } }]);
    await expect(make(first.fetch).auth.passkeys.signIn()).rejects.toMatchObject({ code: "passkey_cancelled" });

    vi.unstubAllGlobals();
    vi.stubGlobal("navigator", {});
    const second = scripted([{ json: { publicKey: { challenge } } }]);
    await expect(make(second.fetch).auth.passkeys.signIn()).rejects.toMatchObject({ code: "passkeys_unsupported" });
  });

  it("refuses malformed options before touching the browser", async () => {
    const browser = stubBrowser();
    const { fetch } = scripted([{ json: { publicKey: { challenge: 5 } } }]);

    await expect(make(fetch).auth.passkeys.signIn()).rejects.toMatchObject({ code: "invalid_options" });
    expect(browser.get).not.toHaveBeenCalled();
  });

  it("lists (array or wrapped) and removes", async () => {
    const { fetch, calls } = scripted([{ json: tokens() }, { json: { passkeys: [{ id: "p1" }] } }, { status: 204 }]);
    const { auth } = make(fetch);
    await auth.signIn({ email: "a@b.co", password: "x" });

    expect(await auth.passkeys.list()).toEqual([{ id: "p1" }]);
    await auth.passkeys.remove("p1/x");

    expect(calls[2]).toMatchObject({ method: "DELETE", url: `${URL_BASE}/v1/passkeys/p1%2Fx` });
  });
});

describe("other checks", () => {
  it("number verification starts without a session and returns the redirect", async () => {
    const { fetch, calls } = scripted([{ json: { redirect_url: "https://operator.example/auth" } }]);

    expect(await make(fetch).auth.startNumberVerification({ phone: "+2250707070707" })).toEqual({ redirectUrl: "https://operator.example/auth" });
    expect(calls[0].headers.authorization).toBeUndefined();
  });

  it("provider_unavailable is a normal AuthApiError the app can fall back from", async () => {
    const { fetch } = scripted([{ json: tokens() }, { status: 503, json: { error: "provider_unavailable" } }]);
    const { auth } = make(fetch);
    await auth.signIn({ email: "a@b.co", password: "x" });

    await expect(auth.simSwap()).rejects.toMatchObject({ status: 503, code: "provider_unavailable" });
  });
});
