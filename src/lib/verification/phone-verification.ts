import "server-only";

/**
 * Phone ownership check for the web channel, through Twilio Verify (SMS).
 * WhatsApp does not need it: the sender number is proven by Meta.
 *
 * Local development without Twilio: set DEV_PHONE_VERIFICATION=true and use
 * code 123456. Never active in production.
 */
const DEV_CODE = "123456";

function devMode(): boolean {
  return process.env.NODE_ENV !== "production" && process.env.DEV_PHONE_VERIFICATION === "true";
}

function twilio() {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const service = process.env.TWILIO_VERIFY_SERVICE_SID;
  if (!sid || !token || !service) return null;
  return {
    url: `https://verify.twilio.com/v2/Services/${service}`,
    auth: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`,
  };
}

export async function startPhoneVerification(phoneE164: string): Promise<{ ok: boolean; error?: string }> {
  const t = twilio();
  if (!t) return devMode() ? { ok: true } : { ok: false, error: "verification_unavailable" };
  const res = await fetch(`${t.url}/Verifications`, {
    method: "POST",
    headers: { Authorization: t.auth, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ To: phoneE164, Channel: "sms", Locale: "pt-BR" }),
  });
  if (!res.ok) {
    console.error("[verify] start failed", res.status, await res.text());
    return { ok: false, error: res.status === 429 ? "too_many_attempts" : "send_failed" };
  }
  return { ok: true };
}

export async function checkPhoneVerification(phoneE164: string, code: string): Promise<boolean> {
  if (!/^\d{4,10}$/.test(code)) return false;
  const t = twilio();
  if (!t) return devMode() && code === DEV_CODE;
  const res = await fetch(`${t.url}/VerificationCheck`, {
    method: "POST",
    headers: { Authorization: t.auth, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ To: phoneE164, Code: code }),
  });
  if (!res.ok) return false;
  const data = (await res.json()) as { status?: string };
  return data.status === "approved";
}
