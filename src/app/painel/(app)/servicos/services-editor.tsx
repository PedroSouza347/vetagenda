"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { formatBRL } from "@/lib/util/format";
import { saveServiceAction } from "../actions";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Service = Record<string, any> & { id: string; vetIds: string[] };

const CATEGORIES = {
  consultation: "Consulta",
  follow_up: "Retorno",
  vaccine: "Vacina",
  exam_lab: "Exame laboratorial",
  exam_imaging: "Exame de imagem",
  pre_surgical: "Avaliação pré-cirúrgica",
  surgery: "Cirurgia",
  hospitalization: "Internação",
} as const;

const RESOURCES = { "": "Nenhuma", consult_room: "Consultório", surgery_room: "Centro cirúrgico", imaging_room: "Sala de imagem", hospital_bed: "Leito" } as const;

const blank = {
  id: undefined as string | undefined,
  name: "",
  category: "consultation",
  durationMinutes: "30",
  priceReais: "",
  bufferBeforeMinutes: "0",
  bufferAfterMinutes: "0",
  preparation: "",
  resourceType: "consult_room",
  bookableByAssistant: true,
  active: true,
  vetIds: [] as string[],
};

export function ServicesEditor({ services, vets }: { services: Service[]; vets: Array<{ id: string; name: string }> }) {
  const router = useRouter();
  const [form, setForm] = useState<typeof blank | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function edit(s: Service) {
    setForm({
      id: s.id,
      name: s.name,
      category: s.category,
      durationMinutes: String(s.duration_minutes),
      priceReais: s.price_cents == null ? "" : (s.price_cents / 100).toFixed(2).replace(".", ","),
      bufferBeforeMinutes: String(s.buffer_before_minutes),
      bufferAfterMinutes: String(s.buffer_after_minutes),
      preparation: s.preparation ?? "",
      resourceType: s.resource_type ?? "",
      bookableByAssistant: s.bookable_by_assistant,
      active: s.active,
      vetIds: s.vetIds,
    });
    setError(null);
  }

  function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    start(async () => {
      const r = await saveServiceAction({
        ...form,
        resourceType: form.resourceType as "",
        category: form.category as "consultation",
        durationMinutes: Number(form.durationMinutes),
        bufferBeforeMinutes: Number(form.bufferBeforeMinutes),
        bufferAfterMinutes: Number(form.bufferAfterMinutes),
      });
      if (r.ok) {
        setForm(null);
        router.refresh();
      } else setError(r.error);
    });
  }

  const f = form;
  const set = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    f && setForm({ ...f, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.value });

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_24rem]">
      <div>
        <button type="button" className="btn-primary mb-4" onClick={() => { setForm({ ...blank }); setError(null); }}>
          Adicionar serviço
        </button>
        <table className="panel w-full overflow-hidden text-sm">
          <thead className="bg-paper text-left">
            <tr>
              <th className="p-2">Serviço</th>
              <th className="p-2">Duração</th>
              <th className="p-2">Preço</th>
              <th className="p-2">Assistente</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {services.map((s) => (
              <tr key={s.id} className={s.active ? "" : "opacity-50"}>
                <td className="p-2">
                  <button type="button" className="text-left font-bold text-collar underline" onClick={() => edit(s)}>
                    {s.name}
                  </button>
                  <span className="block text-ink-soft">{CATEGORIES[s.category as keyof typeof CATEGORIES]}{s.active ? "" : ", inativo"}</span>
                </td>
                <td className="p-2 tabular-nums">
                  {s.duration_minutes} min
                  {(s.buffer_before_minutes || s.buffer_after_minutes) ? <span className="block text-ink-soft">+{s.buffer_before_minutes}/{s.buffer_after_minutes} intervalo</span> : null}
                </td>
                <td className="p-2 tabular-nums">{formatBRL(s.price_cents) ?? "Sob consulta"}</td>
                <td className="p-2">{s.bookable_by_assistant ? "Sim" : "Não"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {f && (
        <form onSubmit={save} className="panel h-fit space-y-3 p-4 lg:sticky lg:top-6">
          <h2 className="text-xl font-bold">{f.id ? "Editar serviço" : "Novo serviço"}</h2>
          <div><label className="label" htmlFor="sv-name">Nome</label><input id="sv-name" className="field" value={f.name} onChange={set("name")} required /></div>
          <div>
            <label className="label" htmlFor="sv-cat">Tipo</label>
            <select id="sv-cat" className="field" value={f.category} onChange={set("category")}>
              {Object.entries(CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div><label className="label" htmlFor="sv-dur">Duração (min)</label><input id="sv-dur" type="number" min={5} max={720} className="field" value={f.durationMinutes} onChange={set("durationMinutes")} required /></div>
            <div><label className="label" htmlFor="sv-price">Preço (R$)</label><input id="sv-price" inputMode="decimal" placeholder="150,00" className="field" value={f.priceReais} onChange={set("priceReais")} /></div>
            <div><label className="label" htmlFor="sv-bb">Intervalo antes</label><input id="sv-bb" type="number" min={0} max={240} className="field" value={f.bufferBeforeMinutes} onChange={set("bufferBeforeMinutes")} /></div>
            <div><label className="label" htmlFor="sv-ba">Intervalo depois</label><input id="sv-ba" type="number" min={0} max={240} className="field" value={f.bufferAfterMinutes} onChange={set("bufferAfterMinutes")} /></div>
          </div>
          <div>
            <label className="label" htmlFor="sv-res">Sala usada</label>
            <select id="sv-res" className="field" value={f.resourceType} onChange={set("resourceType")}>
              {Object.entries(RESOURCES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div><label className="label" htmlFor="sv-prep">Preparo</label><textarea id="sv-prep" rows={2} className="field" placeholder="Ex.: jejum de 8 horas" value={f.preparation} onChange={set("preparation")} /></div>
          <fieldset>
            <legend className="label">Quem atende</legend>
            {vets.map((v) => (
              <label key={v.id} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 accent-collar"
                  checked={f.vetIds.includes(v.id)}
                  onChange={(e) => setForm({ ...f, vetIds: e.target.checked ? [...f.vetIds, v.id] : f.vetIds.filter((id) => id !== v.id) })}
                />
                {v.name}
              </label>
            ))}
          </fieldset>
          <label className="flex items-center gap-2">
            <input type="checkbox" className="size-4 accent-collar" checked={f.bookableByAssistant && f.category !== "hospitalization"} disabled={f.category === "hospitalization"} onChange={set("bookableByAssistant")} />
            Tutores podem agendar pelo assistente
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" className="size-4 accent-collar" checked={f.active} onChange={set("active")} />
            Ativo
          </label>
          {error && <p role="alert" className="font-semibold text-alert">{error}</p>}
          <div className="flex gap-2">
            <button type="submit" className="btn-primary" disabled={pending}>Salvar serviço</button>
            <button type="button" className="btn-quiet" onClick={() => setForm(null)}>Fechar</button>
          </div>
        </form>
      )}
    </div>
  );
}
