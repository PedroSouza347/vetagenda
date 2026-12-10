import { timingSafeEqual } from "node:crypto";

/** Cron endpoints require `Authorization: Bearer $CRON_SECRET` (what Vercel Cron sends). */
export function cronAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const a = Buffer.from(req.headers.get("authorization") ?? "");
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}
