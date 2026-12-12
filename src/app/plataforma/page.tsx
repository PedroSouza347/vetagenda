import type { Metadata } from "next";
import { signOutAction } from "@/app/painel/(app)/actions";
import { requirePlatformAdmin } from "@/lib/auth/platform";
import { ClinicRow, NewClinicForm } from "./clinic-forms";

export const metadata: Metadata = { title: "Plataforma" };
export const dynamic = "force-dynamic";

export default async function PlatformPage() {
  const { supabase } = await requirePlatformAdmin();
  const { data: clinics, error } = await supabase
    .from("clinics")
    .select("id, slug, name, subscription_plan, subscription_status, active")
    .order("name");
  if (error) throw error;
  return (
    <main className="mx-auto max-w-4xl space-y-8 px-4 py-8">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-3xl font-bold">Clínicas da plataforma</h1>
        <form action={signOutAction}>
          <button type="submit" className="btn-quiet">Sair</button>
        </form>
      </div>
      <p className="max-w-prose text-ink-soft">
        Suspender uma clínica tira do ar a página pública, o painel, o WhatsApp e os lembretes. Os dados são mantidos.
      </p>
      <ul className="panel divide-y divide-line">
        {clinics.map((c) => (
          <ClinicRow key={c.id} clinic={c} />
        ))}
        {clinics.length === 0 && <li className="p-4 text-ink-soft">Cadastre a primeira clínica abaixo.</li>}
      </ul>
      <NewClinicForm />
    </main>
  );
}
