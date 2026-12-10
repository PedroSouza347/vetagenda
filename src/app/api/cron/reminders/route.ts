import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/cron";
import { sendEmail, sendSms, sendWhatsAppTemplate } from "@/lib/notify/senders";
import { dispatchDueReminders } from "@/lib/reminders/dispatch";
import { supabaseAdmin } from "@/lib/supabase/admin";

export const maxDuration = 300;

export async function GET(req: Request) {
  if (!cronAuthorized(req)) return new NextResponse("Unauthorized", { status: 401 });
  const report = await dispatchDueReminders(supabaseAdmin(), {
    email: sendEmail,
    sms: sendSms,
    whatsappTemplate: sendWhatsAppTemplate,
  });
  return NextResponse.json(report);
}
