import type { Metadata } from "next";
import { readUnsubscribeToken } from "@/lib/notify/unsubscribe";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { optOutAction } from "./actions";

export const metadata: Metadata = { title: "Parar lembretes", robots: { index: false } };

export default async function OptOutPage({ searchParams }: { searchParams: Promise<{ t?: string; ok?: string }> }) {
  const { t, ok } = await searchParams;
  const who = readUnsubscribeToken(t);
  let clinicName: string | null = null;
  if (who) {
    const { data } = await supabaseAdmin().from("clinics").select("name").eq("id", who.clinicId).maybeSingle();
    clinicName = data?.name ?? null;
  }

  return (
    <main className="mx-auto max-w-lg px-5 py-16">
      <h1 className="mb-4 text-3xl font-bold">Lembretes</h1>
      {!who || !clinicName ? (
        <p>Este link não é válido. Se quiser parar os lembretes, responda SAIR a uma mensagem da clínica ou fale com ela.</p>
      ) : ok ? (
        <p className="rounded-lg bg-ok/10 px-4 py-3 font-semibold text-ok">
          Pronto. Você não vai mais receber lembretes da {clinicName}. Para voltar a receber, fale com a clínica.
        </p>
      ) : (
        <form action={optOutAction} className="space-y-4">
          <input type="hidden" name="t" value={t} />
          <p>
            Você vai parar de receber lembretes de consultas e vacinas da <strong>{clinicName}</strong> por e-mail, SMS e
            WhatsApp. Seus agendamentos continuam valendo.
          </p>
          <button type="submit" className="btn-primary">Parar lembretes</button>
        </form>
      )}
    </main>
  );
}
