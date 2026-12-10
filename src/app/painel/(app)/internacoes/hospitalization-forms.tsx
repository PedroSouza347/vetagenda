"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { createHospitalizationAction, searchTutorsAction, updateHospitalizationAction } from "../actions";

export function HospitalizationActions({ id, status }: { id: string; status: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (action: "admit" | "discharge" | "cancel") =>
    start(async () => {
      const r = await updateHospitalizationAction({ id, action });
      if (r.ok) router.refresh();
      else window.alert(r.error);
    });
  return (
    <div className="flex flex-wrap gap-2">
      {status === "scheduled" && <button type="button" className="btn-quiet py-1 text-sm" disabled={pending} onClick={() => run("admit")}>Dar entrada</button>}
      {status === "active" && <button type="button" className="btn-quiet py-1 text-sm" disabled={pending} onClick={() => run("discharge")}>Dar alta</button>}
      {(status === "scheduled" || status === "active") && (
        <button type="button" className="text-sm text-alert underline" disabled={pending} onClick={() => window.confirm("Cancelar esta internação?") && run("cancel")}>Cancelar</button>
      )}
    </div>
  );
}

export function NewHospitalization({ beds, vets }: { beds: Array<{ id: string; name: string }>; vets: Array<{ id: string; name: string }> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [query, setQuery] = useState("");
  const [pets, setPets] = useState<Array<{ id: string; label: string }>>([]);
  const [f, setF] = useState({ petId: "", bedId: beds[0]?.id ?? "", vetId: "", admittedAt: "", expectedDischargeAt: "", reason: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  return (
    <section className="panel space-y-3 p-4" aria-labelledby="new-h">
      <h2 id="new-h" className="text-xl font-bold">Registrar internação</h2>
      <div className="flex gap-2">
        <label htmlFor="h-q" className="sr-only">Buscar tutor</label>
        <input id="h-q" className="field" placeholder="Nome ou telefone do tutor" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button
          type="button"
          className="btn-quiet"
          disabled={pending || query.trim().length < 2}
          onClick={() =>
            start(async () => {
              const r = await searchTutorsAction(query);
              const list = r.ok ? (r.data ?? []).flatMap((t) => t.pets.map((p) => ({ id: p.id, label: `${p.name} (${t.name})` }))) : [];
              setPets(list);
              setF((cur) => ({ ...cur, petId: list[0]?.id ?? "" }));
            })
          }
        >
          Buscar
        </button>
      </div>
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await createHospitalizationAction({ ...f, vetId: f.vetId || undefined, reason: f.reason || undefined });
            setMsg(r.ok ? { ok: true, text: "Internação registrada." } : { ok: false, text: r.error });
            if (r.ok) router.refresh();
          });
        }}
      >
        <div>
          <label className="label" htmlFor="h-pet">Pet</label>
          <select id="h-pet" className="field" value={f.petId} onChange={set("petId")} required>
            {pets.length === 0 && <option value="">Busque o tutor primeiro</option>}
            {pets.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="h-bed">Leito</label>
          <select id="h-bed" className="field" value={f.bedId} onChange={set("bedId")} required>
            {beds.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </div>
        <div><label className="label" htmlFor="h-in">Entrada</label><input id="h-in" type="datetime-local" className="field" value={f.admittedAt} onChange={set("admittedAt")} required /></div>
        <div><label className="label" htmlFor="h-out">Alta prevista</label><input id="h-out" type="datetime-local" className="field" value={f.expectedDischargeAt} onChange={set("expectedDischargeAt")} required /></div>
        <div>
          <label className="label" htmlFor="h-vet">Veterinário responsável</label>
          <select id="h-vet" className="field" value={f.vetId} onChange={set("vetId")}>
            <option value="">Não definido</option>
            {vets.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </div>
        <div><label className="label" htmlFor="h-reason">Motivo</label><input id="h-reason" className="field" value={f.reason} onChange={set("reason")} /></div>
        <div className="flex items-center gap-3 sm:col-span-2">
          <button type="submit" className="btn-primary" disabled={pending || !f.petId}>Registrar internação</button>
          {msg && <p role="status" className={msg.ok ? "text-ok" : "font-semibold text-alert"}>{msg.text}</p>}
        </div>
      </form>
    </section>
  );
}
