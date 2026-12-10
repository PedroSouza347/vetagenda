import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { publicContext } from "@/lib/public/context";
import { formatBRL } from "@/lib/util/format";
import { formatPhoneBR } from "@/lib/util/phone";
import { ChatPanel } from "./chat-panel";

export const dynamic = "force-dynamic";

const WEEKDAYS = ["", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"];

const CATEGORY_LABELS: Record<string, string> = {
  consultation: "Consultas",
  follow_up: "Consultas",
  pre_surgical: "Consultas",
  vaccine: "Vacinas",
  exam_lab: "Exames",
  exam_imaging: "Exames",
  surgery: "Cirurgias",
  hospitalization: "Internação",
};

async function load(slug: string) {
  const { clinic, repo, db } = await publicContext(slug);
  if (!clinic) return null;
  const [services, { data: rules }] = await Promise.all([
    repo.listServices(clinic.id),
    db.from("availability_rules").select("weekday, start_time, end_time").eq("clinic_id", clinic.id),
  ]);

  // Opening hours = union of the vets' hours per weekday (earliest start, latest end).
  const hours = new Map<number, { start: string; end: string }>();
  for (const r of rules ?? []) {
    const cur = hours.get(r.weekday);
    const start = String(r.start_time).slice(0, 5);
    const end = String(r.end_time).slice(0, 5);
    hours.set(r.weekday, { start: cur && cur.start < start ? cur.start : start, end: cur && cur.end > end ? cur.end : end });
  }
  return { clinic, services, hours: [...hours.entries()].sort(([a], [b]) => a - b) };
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const data = await load((await params).slug);
  return data ? { title: `Agendar na ${data.clinic.name}`, description: data.clinic.about ?? undefined } : {};
}

export default async function ClinicPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const data = await load(slug);
  if (!data) notFound();
  const { clinic, services, hours } = data;

  const groups = new Map<string, typeof services>();
  for (const s of services) {
    const key = CATEGORY_LABELS[s.category] ?? "Outros";
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }

  return (
    <div className="mx-auto max-w-6xl px-4 pb-16 pt-6 md:px-8 md:pt-10">
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:items-start">
        {/* Chat first on mobile; sticky on the right on desktop */}
        <section aria-labelledby="clinic-name" className="order-1 lg:sticky lg:top-6 lg:order-2">
          <h1 id="clinic-name" className="mb-1 text-4xl font-extrabold md:text-5xl">
            {clinic.name}
          </h1>
          <p className="mb-4 text-ink-soft">Marque, remarque ou cancele pelo chat. Se preferir, fale por voz.</p>
          <ChatPanel slug={clinic.slug} clinicName={clinic.name} />
        </section>

        <div className="order-2 space-y-10 lg:order-1">
          {clinic.about && <p className="max-w-prose text-lg">{clinic.about}</p>}

          <section aria-labelledby="services">
            <h2 id="services" className="mb-4 text-2xl font-bold">
              Serviços e preços
            </h2>
            <div className="space-y-6">
              {[...groups.entries()].map(([group, list]) => (
                <div key={group}>
                  <h3 className="mb-2 text-lg font-bold text-ink-soft">{group}</h3>
                  <ul className="divide-y divide-line border-y border-line">
                    {list.map((s) => (
                      <li key={s.id} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-3">
                        <div className="min-w-0">
                          <p className="font-bold">{s.name}</p>
                          {s.preparation && <p className="text-sm text-ink-soft">Preparo: {s.preparation}</p>}
                          {s.category === "surgery" && (
                            <p className="text-sm text-ink-soft">Requer avaliação pré-cirúrgica.</p>
                          )}
                          {s.category === "hospitalization" && (
                            <p className="text-sm text-ink-soft">Agendada pela equipe da clínica.</p>
                          )}
                        </div>
                        <p className="shrink-0 tabular-nums">
                          {s.category === "hospitalization" ? "diária " : ""}
                          {formatBRL(s.priceCents) ?? "Sob consulta"}
                          <span className="ml-2 text-sm text-ink-soft">
                            {s.category === "hospitalization" ? "" : `${s.durationMinutes} min`}
                          </span>
                        </p>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </section>

          <section aria-labelledby="hours" className="grid gap-8 sm:grid-cols-2">
            <div>
              <h2 id="hours" className="mb-3 text-2xl font-bold">
                Horários
              </h2>
              {hours.length === 0 ? (
                <p className="text-ink-soft">Horários ainda não cadastrados.</p>
              ) : (
                <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
                  {hours.map(([day, h]) => (
                    <div key={day} className="contents">
                      <dt>{WEEKDAYS[day]}</dt>
                      <dd className="tabular-nums">
                        {h.start} às {h.end}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
            <div>
              <h2 className="mb-3 text-2xl font-bold">Contato</h2>
              <address className="not-italic">
                {clinic.address && <p>{clinic.address}</p>}
                {clinic.phoneE164 && (
                  <p>
                    <a href={`tel:${clinic.phoneE164}`}>{formatPhoneBR(clinic.phoneE164)}</a>
                  </p>
                )}
                {clinic.email && (
                  <p>
                    <a href={`mailto:${clinic.email}`}>{clinic.email}</a>
                  </p>
                )}
              </address>
              <p className="mt-3 text-sm text-ink-soft">
                Emergência? Ligue para a clínica ou procure um pronto-atendimento 24h. O chat não faz atendimento de
                urgência.
              </p>
            </div>
          </section>

          <footer className="border-t border-line pt-4 text-sm text-ink-soft">
            <Link href={`/c/${clinic.slug}/privacidade`}>Aviso de privacidade</Link>
            <span className="mx-3" aria-hidden>
              |
            </span>
            <Link href={`/c/${clinic.slug}/meus-dados`}>Exportar ou excluir meus dados</Link>
          </footer>
        </div>
      </div>
    </div>
  );
}
