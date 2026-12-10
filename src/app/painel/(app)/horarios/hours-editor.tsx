"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { addExceptionAction, deleteExceptionAction, saveWeeklyHoursAction } from "../actions";

const DAYS = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"];

type Rule = { weekday: number; start: string; end: string };

export function WeeklyHoursEditor({ vet, rules: initial }: { vet: { id: string; name: string; color: string }; rules: Rule[] }) {
  const router = useRouter();
  const [rules, setRules] = useState(initial);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const update = (i: number, patch: Partial<Rule>) => setRules(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div className="panel p-4" style={{ boxShadow: `inset 4px 0 0 ${vet.color}` }}>
      <h3 className="mb-3 text-lg font-bold">{vet.name}</h3>
      <div className="space-y-2">
        {DAYS.map((label, idx) => {
          const weekday = idx + 1;
          const shifts = rules.map((r, i) => ({ r, i })).filter(({ r }) => r.weekday === weekday);
          return (
            <div key={weekday} className="grid grid-cols-[6rem_1fr] items-start gap-2">
              <span className="pt-2 font-semibold">{label}</span>
              <div className="flex flex-wrap items-center gap-2">
                {shifts.length === 0 && <span className="pt-2 text-ink-soft">Sem atendimento</span>}
                {shifts.map(({ r, i }) => (
                  <span key={i} className="flex items-center gap-1 rounded-lg border border-line px-2 py-1">
                    <input aria-label={`${label}, início`} type="time" className="w-24 bg-transparent" value={r.start} onChange={(e) => update(i, { start: e.target.value })} />
                    <span aria-hidden>às</span>
                    <input aria-label={`${label}, fim`} type="time" className="w-24 bg-transparent" value={r.end} onChange={(e) => update(i, { end: e.target.value })} />
                    <button type="button" className="px-1 text-alert" aria-label={`Remover turno de ${label}`} onClick={() => setRules(rules.filter((_, j) => j !== i))}>
                      ×
                    </button>
                  </span>
                ))}
                <button type="button" className="text-sm text-collar underline" onClick={() => setRules([...rules, { weekday, start: "08:00", end: "12:00" }])}>
                  Adicionar turno
                </button>
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-4 flex items-center gap-3">
        <button
          type="button"
          className="btn-primary"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await saveWeeklyHoursAction({ vetId: vet.id, rules });
              setMsg(r.ok ? { ok: true, text: "Horários salvos." } : { ok: false, text: r.error });
              if (r.ok) router.refresh();
            })
          }
        >
          Salvar horários
        </button>
        {msg && <p role="status" className={msg.ok ? "text-ok" : "text-alert"}>{msg.text}</p>}
      </div>
    </div>
  );
}

export function ExceptionsEditor({
  vets,
  allowClinicWide,
  items,
}: {
  vets: Array<{ id: string; name: string }>;
  allowClinicWide: boolean;
  items: Array<{ id: string; who: string; kind: string; period: string; reason: string | null; canDelete: boolean }>;
}) {
  const router = useRouter();
  const [f, setF] = useState({ vetId: allowClinicWide ? "" : (vets[0]?.id ?? ""), kind: "block", startDate: "", startTime: "00:00", endDate: "", endTime: "23:59", reason: "" });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  return (
    <div className="space-y-4">
      {items.length === 0 ? (
        <p className="text-ink-soft">Nenhuma exceção futura.</p>
      ) : (
        <ul className="panel divide-y divide-line">
          {items.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
              <span>
                <strong>{i.kind === "extra" ? "Horário extra" : "Bloqueio"}</strong> {i.who}: {i.period}
                {i.reason && <span className="block text-sm text-ink-soft">{i.reason}</span>}
              </span>
              {i.canDelete && (
                <button
                  type="button"
                  className="text-sm text-alert underline"
                  disabled={pending}
                  onClick={() => start(async () => { const r = await deleteExceptionAction(i.id); if (r.ok) router.refresh(); else setError(r.error); })}
                >
                  Remover
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <form
        className="panel grid gap-3 p-4 sm:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await addExceptionAction({ ...f, vetId: f.vetId || null, kind: f.kind as "block", endDate: f.endDate || f.startDate, reason: f.reason || undefined });
            if (r.ok) {
              setError(null);
              setF({ ...f, startDate: "", endDate: "", reason: "" });
              router.refresh();
            } else setError(r.error);
          });
        }}
      >
        <h3 className="text-lg font-bold sm:col-span-3">Adicionar exceção</h3>
        <div>
          <label className="label" htmlFor="ex-who">Para</label>
          <select id="ex-who" className="field" value={f.vetId} onChange={set("vetId")}>
            {allowClinicWide && <option value="">Clínica inteira</option>}
            {vets.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="ex-kind">Tipo</label>
          <select id="ex-kind" className="field" value={f.kind} onChange={set("kind")}>
            <option value="block">Bloqueio (feriado, folga)</option>
            <option value="extra">Horário extra</option>
          </select>
        </div>
        <div><label className="label" htmlFor="ex-reason">Motivo</label><input id="ex-reason" className="field" value={f.reason} onChange={set("reason")} /></div>
        <div><label className="label" htmlFor="ex-sd">Início</label><input id="ex-sd" type="date" className="field" value={f.startDate} onChange={set("startDate")} required /></div>
        <div><label className="label" htmlFor="ex-st">Hora inicial</label><input id="ex-st" type="time" className="field" value={f.startTime} onChange={set("startTime")} required /></div>
        <div />
        <div><label className="label" htmlFor="ex-ed">Fim</label><input id="ex-ed" type="date" className="field" value={f.endDate} onChange={set("endDate")} /></div>
        <div><label className="label" htmlFor="ex-et">Hora final</label><input id="ex-et" type="time" className="field" value={f.endTime} onChange={set("endTime")} required /></div>
        <div className="flex items-end"><button type="submit" className="btn-primary w-full" disabled={pending}>Adicionar</button></div>
        {error && <p role="alert" className="font-semibold text-alert sm:col-span-3">{error}</p>}
      </form>
    </div>
  );
}
