import { DateTime } from "luxon";
import { getDashboardContext } from "@/lib/auth/dashboard";
import { supabaseServer } from "@/lib/supabase/server";
import { formatPhoneBR } from "@/lib/util/phone";
import { ClearanceControl } from "./clearance-control";
import { ResumeRemindersButton } from "./resume-reminders";
import { VaccinationControl } from "./vaccination-control";

const br = (iso: string) => iso.split("-").reverse().join("/");

const SPECIES: Record<string, string> = { dog: "Cão", cat: "Gato", bird: "Ave", rabbit: "Coelho", rodent: "Roedor", reptile: "Réptil", other: "Outro" };

export default async function TutorsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const ctx = await getDashboardContext();
  const { q = "" } = await searchParams;
  const supabase = await supabaseServer();
  let req = supabase
    .from("tutors")
    .select("id, name, phone_e164, email, reminders_opt_out, pets(id, name, species, breed, birth_date, weight_kg, neutered, surgery_cleared_until, clearer:veterinarians(name), vaccinations(id, vaccine_name, applied_on, booster_due_on))")
    .eq("clinic_id", ctx.clinicId)
    .order("name")
    .limit(50);
  const term = q.trim();
  if (term) {
    const digits = term.replace(/\D/g, "");
    req = digits.length >= 4 ? req.ilike("phone_e164", `%${digits}%`) : req.ilike("name", `%${term.replace(/[%_]/g, "")}%`);
  }
  const { data: tutors, error } = await req;
  if (error) throw new Error(error.message);
  // Only a vet may grant or revoke surgical clearance (enforced by a trigger too).
  const canClear = ctx.vetId !== null;
  const today = DateTime.now().setZone(ctx.timezone).toISODate()!;

  return (
    <div className="max-w-4xl">
      <h1 className="mb-4 text-3xl font-bold">Tutores e pets</h1>
      <form className="mb-6 flex gap-2" role="search">
        <label htmlFor="q" className="sr-only">Buscar</label>
        <input id="q" name="q" defaultValue={q} className="field max-w-md" placeholder="Nome ou telefone" />
        <button className="btn-quiet" type="submit">Buscar</button>
      </form>
      {(tutors ?? []).length === 0 ? (
        <p className="text-ink-soft">Nenhum tutor encontrado. Tutores são cadastrados pelo assistente ou em Novo agendamento.</p>
      ) : (
        <ul className="space-y-4">
          {(tutors ?? []).map((t) => (
            <li key={t.id} className="panel p-4">
              <p className="text-lg font-bold">{t.name}</p>
              <p className="text-sm text-ink-soft">
                {formatPhoneBR(t.phone_e164)}
                {t.email ? `, ${t.email}` : ""}
                {t.reminders_opt_out ? ". Não recebe lembretes." : ""}
              </p>
              {t.reminders_opt_out && <ResumeRemindersButton tutorId={t.id} />}
              <table className="mt-3 w-full text-sm">
                <thead className="text-left text-ink-soft">
                  <tr><th className="py-1 font-semibold">Pet</th><th className="font-semibold">Dados</th><th className="font-semibold">Vacinas</th><th className="font-semibold">Liberação cirúrgica</th></tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {(t.pets ?? []).map((p) => {
                    const clearedBy = (p.clearer as unknown as { name: string } | null)?.name;
                    const valid = p.surgery_cleared_until && p.surgery_cleared_until >= today;
                    return (
                      <tr key={p.id} className="align-top">
                        <td className="py-2 font-bold">{p.name}</td>
                        <td className="py-2">
                          {[SPECIES[p.species] ?? p.species, p.breed, p.weight_kg ? `${String(p.weight_kg).replace(".", ",")} kg` : null, p.neutered ? "castrado" : null]
                            .filter(Boolean)
                            .join(", ")}
                        </td>
                        <td className="py-2 pr-3">
                          <ul>
                            {[...((p.vaccinations ?? []) as Array<{ id: string; vaccine_name: string; applied_on: string; booster_due_on: string | null }>)]
                              .sort((a, b) => b.applied_on.localeCompare(a.applied_on))
                              .slice(0, 4)
                              .map((v) => (
                                <li key={v.id}>
                                  {v.vaccine_name} em {br(v.applied_on)}
                                  {v.booster_due_on && (
                                    <span className={v.booster_due_on < today ? " font-semibold text-alert" : " text-ink-soft"}>
                                      , reforço {br(v.booster_due_on)}
                                    </span>
                                  )}
                                </li>
                              ))}
                          </ul>
                          <VaccinationControl petId={p.id} today={today} />
                        </td>
                        <td className="py-2">
                          <p className={valid ? "text-ok" : "text-ink-soft"}>
                            {valid
                              ? `Liberado até ${p.surgery_cleared_until!.split("-").reverse().join("/")}${clearedBy ? ` por ${clearedBy}` : ""}`
                              : "Sem liberação"}
                          </p>
                          {canClear && <ClearanceControl petId={p.id} cleared={Boolean(valid)} today={today} />}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
