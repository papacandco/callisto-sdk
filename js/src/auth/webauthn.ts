/**
 * WebAuthn helpers: callisto-auth speaks JSON with base64url binary fields,
 * the browser wants ArrayBuffers. No DOM lib is assumed (the SDK also runs on
 * Node), so the few browser shapes used are declared here.
 */
import { decodeBase64Url, encodeBase64Url } from "./base64url.js";
import { AuthClientError } from "./errors.js";

type Json = Record<string, unknown>;

interface CredentialsContainer {
  create(options: { publicKey: unknown }): Promise<unknown>;
  get(options: { publicKey: unknown }): Promise<unknown>;
}

function container(): CredentialsContainer {
  const nav = (globalThis as { navigator?: { credentials?: CredentialsContainer } }).navigator;
  if (!nav?.credentials || typeof (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential === "undefined") {
    throw new AuthClientError("passkeys_unsupported", "This browser does not support passkeys.");
  }
  return nav.credentials;
}

/** Whether passkeys can be tried here at all (a browser with WebAuthn). */
export function passkeysSupported(): boolean {
  const nav = (globalThis as { navigator?: { credentials?: unknown } }).navigator;
  return Boolean(nav?.credentials) && typeof (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential !== "undefined";
}

function bytes(value: unknown): ArrayBuffer {
  if (typeof value !== "string") throw new AuthClientError("invalid_options", "Malformed passkey options.");
  const raw = decodeBase64Url(value);
  return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
}

function descriptors(list: unknown): unknown {
  if (!Array.isArray(list)) return list;
  return list.map((item: Json) => ({ ...item, id: bytes(item.id) }));
}

/**
 * The server answers `{publicKey: {...}}` (the WebAuthn JSON wrapper) or the
 * bare options; either way the `publicKey` object is returned.
 */
export function unwrapOptions(response: unknown): Json {
  const body = (response ?? {}) as Json;
  const inner = (body.publicKey ?? body.options ?? body) as Json;
  if (typeof inner !== "object" || inner === null || typeof inner.challenge !== "string") {
    throw new AuthClientError("invalid_options", "Malformed passkey options.");
  }
  return inner;
}

export function creationOptions(publicKey: Json): Json {
  const user = { ...(publicKey.user as Json) };
  user.id = bytes(user.id);
  return {
    ...publicKey,
    challenge: bytes(publicKey.challenge),
    user,
    excludeCredentials: descriptors(publicKey.excludeCredentials),
  };
}

export function requestOptions(publicKey: Json): Json {
  return {
    ...publicKey,
    challenge: bytes(publicKey.challenge),
    allowCredentials: descriptors(publicKey.allowCredentials),
  };
}

interface RawCredential {
  id: string;
  rawId: ArrayBuffer;
  type: string;
  authenticatorAttachment?: string | null;
  response: Record<string, unknown> & {
    clientDataJSON: ArrayBuffer;
    attestationObject?: ArrayBuffer;
    authenticatorData?: ArrayBuffer;
    signature?: ArrayBuffer;
    userHandle?: ArrayBuffer | null;
    getTransports?: () => string[];
  };
  getClientExtensionResults?: () => unknown;
}

/** A browser credential as the JSON callisto-auth verifies. */
export function credentialToJson(credential: unknown): Json {
  const c = credential as RawCredential | null;
  if (!c || !c.response) throw new AuthClientError("passkey_cancelled", "No passkey was returned.");
  const r = c.response;
  const response: Json = { clientDataJSON: encodeBase64Url(r.clientDataJSON) };
  if (r.attestationObject) response.attestationObject = encodeBase64Url(r.attestationObject);
  if (r.authenticatorData) response.authenticatorData = encodeBase64Url(r.authenticatorData);
  if (r.signature) response.signature = encodeBase64Url(r.signature);
  if (r.userHandle) response.userHandle = encodeBase64Url(r.userHandle);
  if (typeof r.getTransports === "function") response.transports = r.getTransports();

  return {
    id: c.id,
    rawId: encodeBase64Url(c.rawId),
    type: c.type,
    authenticatorAttachment: c.authenticatorAttachment ?? undefined,
    clientExtensionResults: typeof c.getClientExtensionResults === "function" ? c.getClientExtensionResults() : {},
    response,
  };
}

/** Run navigator.credentials.create with server options; returns the JSON credential. */
export async function createCredential(publicKey: Json): Promise<Json> {
  try {
    return credentialToJson(await container().create({ publicKey: creationOptions(publicKey) }));
  } catch (error) {
    throw wrap(error);
  }
}

/** Run navigator.credentials.get with server options; returns the JSON credential. */
export async function getCredential(publicKey: Json): Promise<Json> {
  try {
    return credentialToJson(await container().get({ publicKey: requestOptions(publicKey) }));
  } catch (error) {
    throw wrap(error);
  }
}

function wrap(error: unknown): Error {
  if (error instanceof AuthClientError) return error;
  const name = (error as { name?: string })?.name;
  if (name === "NotAllowedError" || name === "AbortError") {
    return new AuthClientError("passkey_cancelled", "The passkey request was cancelled or timed out.", error);
  }
  return new AuthClientError("passkey_failed", "The passkey request failed.", error);
}
