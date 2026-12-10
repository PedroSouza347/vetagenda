/**
 * Normalizes a phone number to E.164. Numbers without country code are
 * treated as Brazilian (DDD + number, 10 or 11 digits).
 * Returns null when the input cannot be a valid number.
 */
export function normalizePhone(input: string): string | null {
  const trimmed = input.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (trimmed.startsWith("+")) {
    return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
  }
  const local = digits.replace(/^0+/, "");
  if (/^[1-9]{2}9?\d{8}$/.test(local) && (local.length === 10 || local.length === 11)) {
    return `+55${local}`;
  }
  if (/^55[1-9]{2}9?\d{8}$/.test(local)) return `+${local}`;
  return null;
}

/** "+5511988887777" -> "(11) 98888-7777"; other countries are returned unchanged. */
export function formatPhoneBR(e164: string): string {
  const m = /^\+55(\d{2})(\d{4,5})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}

/** Masks a phone for logs and LLM context: "+55119****7777". */
export function maskPhone(e164: string): string {
  return e164.length > 8 ? `${e164.slice(0, 6)}****${e164.slice(-4)}` : "****";
}
