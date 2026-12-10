/** Wire and public types of the Callisto Auth module. */

/** What a sign-in, a refresh or a step-up returns (callisto-auth, snake_case). */
export interface AuthTokensResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  /** Absent on a reissued access token: the refresh token in storage is unchanged. */
  refresh_token?: string;
  user_id: string;
}

export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  /** Epoch milliseconds at which the access token expires. */
  expiresAt: number;
  userId: string;
}

export interface AuthUser {
  id: string;
  email?: string | null;
  email_verified?: boolean;
  phone?: string | null;
  phone_verified?: boolean;
  display_name?: string | null;
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

/** Where the session is kept between page loads. */
export interface AuthStorage {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
}

export type AuthEvent = "signed_in" | "signed_out" | "refreshed";

export type SocialProvider = "google" | "github" | "facebook" | "apple";

/** The factors a step-up may ask for (spec §2). */
export type StepUpMethod = "otp" | "passkey" | "nv" | "email";

export interface StepUpRequirement {
  min_trust: number;
  methods?: StepUpMethod[];
  max_age_seconds?: number | null;
}

/** The answer of POST /v1/authorize. */
export type AuthorizeResult =
  | { decision: "ok" }
  | { decision: "step_up"; required: StepUpRequirement };

export interface StepUpChallenge {
  methods: StepUpMethod[];
  challengeId?: string;
  /** WebAuthn request options, when the method is `passkey`. */
  publicKey?: unknown;
}

export interface Passkey {
  id: string;
  name?: string | null;
  created_at?: string;
  last_used_at?: string | null;
  backup_eligible?: boolean;
  backup_state?: boolean;
  [key: string]: unknown;
}

export interface AuthOrg {
  id: string;
  name: string;
  slug?: string;
  role?: "owner" | "admin" | "member";
  [key: string]: unknown;
}

/** Claims of a callisto-auth access token (plan §0.3). */
export interface AccessTokenClaims {
  iss: string;
  aud: string;
  sub: string;
  sid: string;
  iat: number;
  exp: number;
  trust: number;
  acr?: string;
  amr: string[];
  role?: string;
  kyc?: number;
  org_id?: string;
  org_role?: "owner" | "admin" | "member";
  scope?: string;
  client_id?: string;
  act?: { sub: string };
  grant?: string;
  app_metadata?: Record<string, unknown>;
  [key: string]: unknown;
}
