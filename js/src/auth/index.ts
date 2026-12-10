export {
  CallistoAuth,
  OtpApi,
  OrgsApi,
  PasskeysApi,
  PhoneOtpApi,
  StepUpFlow,
  browserStorage,
  decodeClaims,
  memoryStorage,
} from "./client.js";
export type { AuthListener, CallistoAuthOptions } from "./client.js";
export { AuthApiError, AuthClientError, AuthTokenError } from "./errors.js";
export { passkeysSupported } from "./webauthn.js";
export { decodeBase64Url, encodeBase64Url } from "./base64url.js";
export {
  CallistoAuthVerifier,
  bearerToken,
  createVerifier,
  hasScopes,
  protectedResourceHandler,
  protectedResourceMetadata,
  protectedResourceMetadataUrl,
  requireTrust,
  verifyBearer,
} from "./server.js";
export type {
  MiddlewareOptions,
  NextLike,
  ProtectedResourceOptions,
  RequestLike,
  ResponseLike,
  VerifierOptions,
} from "./server.js";
export type {
  AccessTokenClaims,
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
