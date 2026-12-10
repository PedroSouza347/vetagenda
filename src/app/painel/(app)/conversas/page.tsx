import { DateTime } from "luxon";
import Link from "next/link";
import { requireRole } from "@/lib/auth/dashboard";
import { supabaseServer } from "@/lib/supabase/server";
import { formatPhoneBR } from "@/lib/util/phone";

const CHANNEL: Record<string, string> = { web_text: "Site (texto)", web_voice: "Site (voz)", whatsapp: "WhatsApp" };

export default async function ConversationsPage({ searchParams }: { searchParams: Promise<{ canal?: string }> }) {
  const ctx = await requireRole(["clinic_admin", "staff"]);
  const { canal } = await searchParams;
  const supabase = await supabaseServer();
  let req = supabase
    .from("conversations")
    .select("id, channel, verified_phone_e164, started_at, last_message_at, tutors(name), conversation_messages(count)")
    .eq("clinic_id", ctx.clinicId)
    .order("last_message_at", { ascending: false })
    .limit(100);
  if (canal && CHANNEL[canal]) req = req.eq("channel", canal);
  const { data, error } = await req;
  if (error) throw new Error(error.message);
  const fmt = (iso: string) => DateTime.fromISO(iso, { zone: ctx.timezone }).toFormat("dd/MM/yyyy HH:mm");

  return (
    <div className="max-w-4xl">
      <h1 className="mb-4 text-3xl font-bold">Conversas do assistente</h1>
      <nav aria-label="Canal" className="mb-4 flex flex-wrap gap-2">
        {[["", "Todos"], ...Object.entries(CHANNEL)].map(([k, v]) => (
          <Link key={k} href={k ? `/painel/conversas?canal=${k}` : "/painel/conversas"} aria-current={(canal ?? "") === k ? "page" : undefined}
            className={`rounded-full border px-3 py-1 text-sm no-underline ${(canal ?? "") === k ? "border-ink bg-ink text-paper" : "border-line bg-surface text-ink"}`}>
            {v}
          </Link>
        ))}
      </nav>
      <ul className="panel divide-y divide-line">
        {(data ?? []).length === 0 && <li className="p-4 text-ink-soft">Nenhuma conversa ainda.</li>}
        {(data ?? []).map((c) => {
          const tutor = c.tutors as unknown as { name: string } | null;
          const count = (c.conversation_messages as unknown as Array<{ count: number }>)[0]?.count ?? 0;
          return (
            <li key={c.id}>
              <Link href={`/painel/conversas/${c.id}`} className="flex flex-wrap justify-between gap-2 p-3 text-ink no-underline hover:bg-paper">
                <span>
                  <strong>{tutor?.name ?? (c.verified_phone_e164 ? formatPhoneBR(c.verified_phone_e164) : "Visitante não identificado")}</strong>
                  <span className="block text-sm text-ink-soft">{CHANNEL[c.channel]}, {count} mensagens</span>
                </span>
                <span className="text-sm tabular-nums text-ink-soft">{fmt(c.last_message_at)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
