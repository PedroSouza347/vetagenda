import { DateTime } from "luxon";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth/dashboard";
import { supabaseServer } from "@/lib/supabase/server";
import { formatPhoneBR } from "@/lib/util/phone";

const TOOL_LABELS: Record<string, string> = {
  get_clinic_info: "Consultou dados da clínica",
  find_tutor_by_phone: "Identificou o tutor",
  register_tutor_and_pet: "Cadastrou tutor ou pet",
  check_availability: "Consultou horários",
  create_appointment: "Criou agendamento",
  reschedule_appointment: "Remarcou agendamento",
  cancel_appointment: "Cancelou agendamento",
  list_tutor_appointments: "Listou agendamentos",
};

export default async function ConversationPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireRole(["clinic_admin", "staff"]);
  const { id } = await params;
  const supabase = await supabaseServer();
  const { data: conv } = await supabase
    .from("conversations")
    .select("id, channel, verified_phone_e164, started_at, tutors(name)")
    .eq("clinic_id", ctx.clinicId)
    .eq("id", id)
    .maybeSingle();
  if (!conv) notFound();
  const { data: messages } = await supabase
    .from("conversation_messages")
    .select("id, role, content, modality, tool_name, tool_output, created_at")
    .eq("conversation_id", id)
    .order("id");
  const tutor = conv.tutors as unknown as { name: string } | null;
  const time = (iso: string) => DateTime.fromISO(iso, { zone: ctx.timezone }).toFormat("dd/MM HH:mm");

  return (
    <div className="max-w-3xl">
      <p className="mb-4"><Link href="/painel/conversas">Voltar para conversas</Link></p>
      <h1 className="mb-1 text-3xl font-bold">{tutor?.name ?? "Visitante"}</h1>
      <p className="mb-6 text-ink-soft">{conv.verified_phone_e164 ? formatPhoneBR(conv.verified_phone_e164) : "Telefone não confirmado"}</p>
      <ol className="space-y-3">
        {(messages ?? []).map((m) => {
          if (m.role === "tool") {
            if (!m.tool_name) return null;
            const ok = (m.tool_output as { ok?: boolean } | null)?.ok;
            return (
              <li key={m.id} className="text-center text-sm text-ink-soft">
                {TOOL_LABELS[m.tool_name] ?? m.tool_name}
                {ok === false ? " (sem sucesso)" : ""}
              </li>
            );
          }
          if (!m.content) return null;
          const user = m.role === "user";
          return (
            <li key={m.id} className={user ? "flex justify-end" : "flex justify-start"}>
              <div className={`max-w-[85%] rounded-2xl px-4 py-2 ${user ? "bg-ink text-paper" : "bg-surface"}`}>
                <p className="whitespace-pre-wrap">{m.content}</p>
                <p className="mt-1 text-xs opacity-70">
                  {time(m.created_at)}
                  {m.modality === "voice" ? ", por voz" : ""}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
