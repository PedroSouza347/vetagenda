import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const GOOGLE_SCOPES = [
  "openid",
  "email",
  // Create/update/delete our events and read the vet's events to block busy times.
  "https://www.googleapis.com/auth/calendar.events",
];

function stateSecret(): Buffer {
  const raw = process.env.SESSION_SECRET;
  if (!raw || raw.length < 32) throw new Error("SESSION_SECRET must be set (at least 32 characters)");
  return Buffer.from(raw);
}

const sign = (body: string) => createHmac("sha256", stateSecret()).update(`gstate:${body}`).digest("base64url");

export interface OAuthState {
  clinicId: string;
  vetId: string;
  userId: string;
  nonce: string;
  exp: number;
}

export function encodeState(s: Omit<OAuthState, "nonce" | "exp">): { state: string; nonce: string } {
  const nonce = randomBytes(16).toString("base64url");
  const body = Buffer.from(JSON.stringify({ ...s, nonce, exp: Math.floor(Date.now() / 1000) + 600 })).toString("base64url");
  return { state: `${body}.${sign(body)}`, nonce };
}

/** Validates the signature, expiry and that the nonce matches the browser cookie (CSRF). */
export function decodeState(state: string | null, cookieNonce: string | undefined): OAuthState | null {
  if (!state || !cookieNonce) return null;
  const [body, mac] = state.split(".");
  if (!body || !mac) return null;
  const a = Buffer.from(mac);
  const b = Buffer.from(sign(body));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const s = JSON.parse(Buffer.from(body, "base64url").toString()) as OAuthState;
  if (s.exp < Date.now() / 1000 || s.nonce !== cookieNonce) return null;
  return s;
}

function config() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const redirectUri = process.env.GOOGLE_REDIRECT_URI;
  if (!clientId || !clientSecret || !redirectUri) throw new Error("Google OAuth não configurado");
  return { clientId, clientSecret, redirectUri };
}

export function googleConfigured(): boolean {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REDIRECT_URI);
}

export function authorizationUrl(state: string, loginHint?: string): string {
  const { clientId, redirectUri } = config();
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GOOGLE_SCOPES.join(" "),
    access_type: "offline",
    // Always ask, so Google returns a refresh token even on reconnects.
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  if (loginHint) params.set("login_hint", loginHint);
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

export interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  id_token?: string;
  scope?: string;
}

/** Thrown when Google says the grant is gone (user revoked access or token expired). */
export class GrantRevokedError extends Error {}

async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
  const json = (await res.json().catch(() => ({}))) as TokenResponse & { error?: string; error_description?: string };
  if (!res.ok) {
    if (json.error === "invalid_grant") throw new GrantRevokedError(json.error_description ?? "invalid_grant");
    throw new Error(`Google token ${res.status}: ${json.error ?? ""} ${json.error_description ?? ""}`.trim());
  }
  return json;
}

export function exchangeCode(code: string): Promise<TokenResponse> {
  const { clientId, clientSecret, redirectUri } = config();
  return tokenRequest({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code" });
}

export function refreshAccessToken(refreshToken: string): Promise<TokenResponse> {
  const { clientId, clientSecret } = config();
  return tokenRequest({ refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret, grant_type: "refresh_token" });
}

/** Email claim from the id_token returned by the token endpoint (received over TLS from Google). */
export function emailFromIdToken(idToken: string | undefined): string | null {
  const payload = idToken?.split(".")[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as { email?: string };
    return claims.email ?? null;
  } catch {
    return null;
  }
}

export async function revokeToken(token: string): Promise<void> {
  await fetch("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }),
  }).catch(() => undefined);
}
