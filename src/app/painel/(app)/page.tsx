import { DateTime } from "luxon";
import Link from "next/link";
import { getDashboardContext } from "@/lib/auth/dashboard";
import { supabaseServer } from "@/lib/supabase/server";
import { type AgendaColumn, type AgendaItem, AgendaBoard, type AgendaShade } from "./agenda-board";

const SHORT_DAYS = ["", "seg", "ter", "qua", "qui", "sex", "sáb", "dom"];
const CATEGORY_LABEL: Record<string, string> = {
  consultation: "Consulta",
  follow_up: "Retorno",
  vaccine: "Vacina",
  exam_lab: "Exame",
  exam_imaging: "Imagem",
  pre_surgical: "Pré-cirúrgica",
  surgery: "Cirurgia",
};

type Search = Promise<{ data?: string; vista?: string; vet?: string }>;

export default async function AgendaPage({ searchParams }: { searchParams: Search }) {
  const ctx = await getDashboardContext();
  const sp = await searchParams;
  const tz = ctx.timezone;
  const supabase = await supabaseServer();

  const today = DateTime.now().setZone(tz).startOf("day");
  const parsed = sp.data ? DateTime.fromISO(sp.data, { zone: tz }) : today;
  const day = parsed.isValid ? parsed.startOf("day") : today;
  const view = sp.vista === "semana" ? "semana" : "dia";

  const { data: vetRows } = await supabase
    .from("veterinarians")
    .select("id, name, color")
    .eq("clinic_id", ctx.clinicId)
    .eq("active", true)
    .order("name");
  const allVets = vetRows ?? [];
  const vets = ctx.role === "veterinarian" ? allVets.filter((v) => v.id === ctx.vetId) : allVets;
  const weekVet = vets.find((v) => v.id === sp.vet) ?? vets.find((v) => v.id === ctx.vetId) ?? vets[0];

  const rangeStart = view === "dia" ? day : day.startOf("week");
  const rangeEnd = view === "dia" ? day.plus({ days: 1 }) : rangeStart.plus({ days: 7 });

  const columns: AgendaColumn[] =
    view === "dia"
      ? vets.map((v) => ({ key: v.id, label: v.name, date: day.toISODate()!, vetId: v.id, color: v.color }))
      : weekVet
        ? Array.from({ length: 7 }, (_, i) => {
            const d = rangeStart.plus({ days: i });
            return {
              key: d.toISODate()!,
              label: `${SHORT_DAYS[d.weekday]} ${d.toFormat("dd/MM")}`,
              date: d.toISODate()!,
              vetId: weekVet.id,
              color: weekVet.color,
            };
          })
        : [];

  const vetIds = view === "dia" ? vets.map((v) => v.id) : weekVet ? [weekVet.id] : [];
  const [appts, rules, exceptions, busy] = await Promise.all([
    supabase
      .from("appointments")
      .select("id, vet_id, starts_at, ends_at, blocked_start, blocked_end, status, source, notes, services(name, category), pets(name, species), tutors(name, phone_e164)")
      .eq("clinic_id", ctx.clinicId)
      .in("vet_id", vetIds.length ? vetIds : ["00000000-0000-0000-0000-000000000000"])
      .gte("starts_at", rangeStart.toISO()!)
      .lt("starts_at", rangeEnd.toISO()!)
      .neq("status", "cancelled")
      .order("starts_at"),
    supabase.from("availability_rules").select("vet_id, weekday, start_time, end_time").eq("clinic_id", ctx.clinicId),
    supabase
      .from("availability_exceptions")
      .select("vet_id, kind, starts_at, ends_at, reason")
      .eq("clinic_id", ctx.clinicId)
      .lt("starts_at", rangeEnd.toISO()!)
      .gt("ends_at", rangeStart.toISO()!),
    supabase
      .from("external_busy_blocks")
      .select("vet_id, starts_at, ends_at")
      .eq("clinic_id", ctx.clinicId)
      .lt("starts_at", rangeEnd.toISO()!)
      .gt("ends_at", rangeStart.toISO()!),
  ]);

  const colKeyFor = (vetId: string, date: DateTime) => (view === "dia" ? vetId : date.toISODate()!);
  const minutesOf = (d: DateTime) => d.hour * 60 + d.minute;

  const items: AgendaItem[] = (appts.data ?? []).map((a) => {
    const s = DateTime.fromISO(a.starts_at, { zone: tz });
    const e = DateTime.fromISO(a.ends_at, { zone: tz });
    const service = a.services as unknown as { name: string; category: string } | null;
    const pet = a.pets as unknown as { name: string } | null;
    const tutor = a.tutors as unknown as { name: string; phone_e164: string } | null;
    return {
      id: a.id,
      columnKey: colKeyFor(a.vet_id, s),
      vetId: a.vet_id,
      date: s.toISODate()!,
      startMin: minutesOf(s),
      endMin: minutesOf(e) || 24 * 60,
      bufferBeforeMin: Math.round(s.diff(DateTime.fromISO(a.blocked_start, { zone: tz }), "minutes").minutes),
      bufferAfterMin: Math.round(DateTime.fromISO(a.blocked_end, { zone: tz }).diff(e, "minutes").minutes),
      petName: pet?.name ?? "Pet",
      serviceName: service?.name ?? "",
      category: CATEGORY_LABEL[service?.category ?? ""] ?? "",
      timeLabel: `${s.toFormat("HH:mm")}–${e.toFormat("HH:mm")}`,
      status: a.status,
      source: a.source,
      tutorName: tutor?.name ?? "",
      tutorPhone: tutor?.phone_e164 ?? "",
      notes: a.notes,
    };
  });

  // Shading: outside working hours, block exceptions and external busy times.
  const shades: AgendaShade[] = [];
  for (const col of columns) {
    const d = DateTime.fromISO(col.date, { zone: tz });
    const dayRules = (rules.data ?? []).filter((r) => r.vet_id === col.vetId && r.weekday === d.weekday);
    const working = dayRules.map((r) => {
      const [sh, sm] = String(r.start_time).split(":").map(Number);
      const [eh, em] = String(r.end_time).split(":").map(Number);
      return { start: sh! * 60 + sm!, end: eh! * 60 + em! };
    });
    shades.push({ columnKey: col.key, kind: "open", ranges: working });
    const clip = (sIso: string, eIso: string) => {
      const s = DateTime.fromISO(sIso, { zone: tz });
      const e = DateTime.fromISO(eIso, { zone: tz });
      const dayStart = d.startOf("day");
      const dayEnd = dayStart.plus({ days: 1 });
      if (e <= dayStart || s >= dayEnd) return null;
      return { start: s < dayStart ? 0 : minutesOf(s), end: e >= dayEnd ? 24 * 60 : minutesOf(e) };
    };
    for (const ex of exceptions.data ?? []) {
      if (ex.vet_id && ex.vet_id !== col.vetId) continue;
      const r = clip(ex.starts_at, ex.ends_at);
      if (r) shades.push({ columnKey: col.key, kind: ex.kind === "extra" ? "open" : "blocked", ranges: [r], label: ex.reason ?? undefined });
    }
    for (const b of busy.data ?? []) {
      if (b.vet_id !== col.vetId) continue;
      const r = clip(b.starts_at, b.ends_at);
      if (r) shades.push({ columnKey: col.key, kind: "external", ranges: [r], label: "Google Agenda" });
    }
  }

  const allMinutes = [
    ...shades.filter((s) => s.kind === "open").flatMap((s) => s.ranges.flatMap((r) => [r.start, r.end])),
    ...items.flatMap((i) => [i.startMin, i.endMin]),
  ];
  const startHour = Math.max(0, Math.floor((Math.min(8 * 60, ...allMinutes) - 30) / 60));
  const endHour = Math.min(24, Math.ceil((Math.max(18 * 60, ...allMinutes) + 30) / 60));

  const step = view === "dia" ? { days: 1 } : { weeks: 1 };
  const link = (d: DateTime, v = view, vet = weekVet?.id) =>
    `/painel?data=${d.toISODate()}&vista=${v}${v === "semana" && vet ? `&vet=${vet}` : ""}`;
  const title =
    view === "dia"
      ? day.setLocale("pt-BR").toFormat("cccc, dd/MM/yyyy")
      : `Semana de ${rangeStart.toFormat("dd/MM")} a ${rangeEnd.minus({ days: 1 }).toFormat("dd/MM/yyyy")}`;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-bold first-letter:uppercase">{title}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Link className="btn-quiet no-underline" href={link(day.minus(step))} aria-label="Anterior">
            ‹
          </Link>
          <Link className="btn-quiet no-underline" href={link(today)}>
            Hoje
          </Link>
          <Link className="btn-quiet no-underline" href={link(day.plus(step))} aria-label="Próximo">
            ›
          </Link>
          <div className="ml-2 flex overflow-hidden rounded-lg border border-line" role="group" aria-label="Visualização">
            <Link href={link(day, "dia")} aria-current={view === "dia" ? "page" : undefined} className={`px-3 py-2 no-underline ${view === "dia" ? "bg-ink text-paper" : "bg-surface text-ink"}`}>
              Dia
            </Link>
            <Link href={link(day, "semana")} aria-current={view === "semana" ? "page" : undefined} className={`px-3 py-2 no-underline ${view === "semana" ? "bg-ink text-paper" : "bg-surface text-ink"}`}>
              Semana
            </Link>
          </div>
          <Link href="/painel/agendar" className="btn-primary no-underline">
            Novo agendamento
          </Link>
        </div>
      </div>

      {view === "semana" && vets.length > 1 && (
        <nav aria-label="Veterinário" className="mb-4 flex flex-wrap gap-2">
          {vets.map((v) => (
            <Link
              key={v.id}
              href={link(day, "semana", v.id)}
              aria-current={v.id === weekVet?.id ? "true" : undefined}
              className={`rounded-full border px-3 py-1 text-sm no-underline ${v.id === weekVet?.id ? "border-ink bg-ink text-paper" : "border-line bg-surface text-ink"}`}
            >
              <span className="mr-2 inline-block size-2.5 rounded-full" style={{ background: v.color }} aria-hidden />
              {v.name}
            </Link>
          ))}
        </nav>
      )}

      {columns.length === 0 ? (
        <p className="panel p-6">
          Nenhum veterinário ativo. Cadastre a equipe e os horários em <Link href="/painel/horarios">Horários</Link>.
        </p>
      ) : (
        <AgendaBoard columns={columns} items={items} shades={shades} startHour={startHour} endHour={endHour} />
      )}
    </div>
  );
}
