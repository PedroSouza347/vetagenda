"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { formatPhoneBR } from "@/lib/util/phone";
import { bookAppointmentAction, createTutorWithPetAction, findSlotsAction, searchTutorsAction } from "../actions";

type Tutor = { id: string; name: string; phone: string; pets: Array<{ id: string; name: string; species: string; surgeryClearedUntil: string | null }> };
type Slot = { startsAt: string; label: string; vetId: string; vetName: string };

const SPECIES = { dog: "Cão", cat: "Gato", bird: "Ave", rabbit: "Coelho", rodent: "Roedor", reptile: "Réptil", other: "Outro" } as const;

export function BookingForm({
  services,
  vets,
  today,
}: {
  services: Array<{ id: string; name: string; category: string; duration_minutes: number; preparation: string | null }>;
  vets: Array<{ id: string; name: string }>;
  today: string;
}) {
  const [pending, start] = useTransition();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Tutor[] | null>(null);
  const [tutor, setTutor] = useState<Tutor | null>(null);
  const [petId, setPetId] = useState("");
  const [creating, setCreating] = useState(false);
  const [serviceId, setServiceId] = useState("");
  const [vetId, setVetId] = useState("");
  const [date, setDate] = useState(today);
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [notes, setNotes] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const service = services.find((s) => s.id === serviceId);
  const pet = tutor?.pets.find((p) => p.id === petId);
  const surgeryBlocked = service?.category === "surgery" && (!pet?.surgeryClearedUntil || pet.surgeryClearedUntil < date);

  function search(e: React.FormEvent) {
    e.preventDefault();
    start(async () => {
      const r = await searchTutorsAction(query);
      setResults(r.ok ? (r.data ?? []) : []);
      if (!r.ok) setMsg({ kind: "error", text: r.error });
    });
  }

  function loadSlots() {
    if (!serviceId) return;
    setSlot(null);
    start(async () => {
      const r = await findSlotsAction({ serviceId, date, vetId: vetId || undefined });
      if (r.ok) setSlots(r.data ?? []);
      else setMsg({ kind: "error", text: r.error });
    });
  }

  function book() {
    if (!tutor || !petId || !slot) return;
    start(async () => {
      const r = await bookAppointmentAction({ serviceId, vetId: slot.vetId, tutorId: tutor.id, petId, startsAt: slot.startsAt, notes: notes || undefined });
      if (r.ok) {
        setMsg({ kind: "ok", text: `Agendado: ${pet?.name}, ${service?.name}, ${date.split("-").reverse().join("/")} às ${slot.label} com ${slot.vetName}.` });
        setSlots(null);
        setSlot(null);
      } else {
        setMsg({ kind: "error", text: r.error });
        loadSlots();
      }
    });
  }

  return (
    <div className="space-y-8">
      {msg && (
        <p role="status" className={`rounded-lg px-3 py-2 font-semibold ${msg.kind === "ok" ? "bg-ok/10 text-ok" : "bg-alert/10 text-alert"}`}>
          {msg.text} {msg.kind === "ok" && <Link href={`/painel?data=${date}`}>Ver na agenda</Link>}
        </p>
      )}

      <section aria-labelledby="s-tutor">
        <h2 id="s-tutor" className="mb-3 text-xl font-bold">Tutor e pet</h2>
        {tutor ? (
          <div className="panel space-y-3 p-4">
            <p>
              <strong>{tutor.name}</strong> {formatPhoneBR(tutor.phone)}{" "}
              <button type="button" className="ml-2 text-sm text-collar underline" onClick={() => { setTutor(null); setPetId(""); }}>
                Trocar
              </button>
            </p>
            {tutor.pets.length === 0 ? (
              <p className="text-ink-soft">Esse tutor ainda não tem pets cadastrados. Cadastre em Tutores e pets.</p>
            ) : (
              <fieldset className="flex flex-wrap gap-2">
                <legend className="label">Pet</legend>
                {tutor.pets.map((p) => (
                  <label key={p.id} className={`cursor-pointer rounded-lg border px-3 py-2 ${petId === p.id ? "border-ink bg-ink text-paper" : "border-line bg-surface"}`}>
                    <input type="radio" name="pet" value={p.id} className="sr-only" checked={petId === p.id} onChange={() => setPetId(p.id)} />
                    {p.name} <span className="text-sm opacity-75">({SPECIES[p.species as keyof typeof SPECIES] ?? p.species})</span>
                  </label>
                ))}
              </fieldset>
            )}
          </div>
        ) : creating ? (
          <NewTutorForm
            busy={pending}
            onCancel={() => setCreating(false)}
            onSubmit={(data) =>
              start(async () => {
                const r = await createTutorWithPetAction(data);
                if (!r.ok || !r.data) return setMsg({ kind: "error", text: r.ok ? "Erro" : r.error });
                setTutor({ id: r.data.tutorId, name: data.name, phone: data.phone, pets: [{ id: r.data.petId, name: data.pet.name, species: data.pet.species, surgeryClearedUntil: null }] });
                setPetId(r.data.petId);
                setCreating(false);
                setMsg(null);
              })
            }
          />
        ) : (
          <div className="space-y-3">
            <form onSubmit={search} className="flex gap-2">
              <label htmlFor="q" className="sr-only">Buscar tutor</label>
              <input id="q" className="field" placeholder="Nome ou telefone do tutor" value={query} onChange={(e) => setQuery(e.target.value)} minLength={2} required />
              <button type="submit" className="btn-quiet" disabled={pending}>Buscar</button>
            </form>
            {results && (
              <ul className="panel divide-y divide-line">
                {results.length === 0 && <li className="p-3 text-ink-soft">Nenhum tutor encontrado.</li>}
                {results.map((t) => (
                  <li key={t.id}>
                    <button type="button" className="w-full p-3 text-left hover:bg-paper" onClick={() => { setTutor(t); setPetId(t.pets[0]?.id ?? ""); }}>
                      <strong>{t.name}</strong> {formatPhoneBR(t.phone)}
                      <span className="block text-sm text-ink-soft">{t.pets.map((p) => p.name).join(", ") || "sem pets"}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <button type="button" className="text-collar underline" onClick={() => setCreating(true)}>Cadastrar novo tutor</button>
          </div>
        )}
      </section>

      <section aria-labelledby="s-service">
        <h2 id="s-service" className="mb-3 text-xl font-bold">Serviço e horário</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-3">
            <label htmlFor="service" className="label">Serviço</label>
            <select id="service" className="field" value={serviceId} onChange={(e) => { setServiceId(e.target.value); setSlots(null); }}>
              <option value="">Escolha um serviço</option>
              {services.map((s) => (
                <option key={s.id} value={s.id}>{s.name} ({s.duration_minutes} min)</option>
              ))}
            </select>
            {service?.preparation && <p className="mt-1 text-sm text-ink-soft">Preparo: {service.preparation}</p>}
          </div>
          <div>
            <label htmlFor="date" className="label">Data</label>
            <input id="date" type="date" className="field" value={date} min={today} onChange={(e) => { setDate(e.target.value); setSlots(null); }} />
          </div>
          <div>
            <label htmlFor="vet" className="label">Veterinário</label>
            <select id="vet" className="field" value={vetId} onChange={(e) => { setVetId(e.target.value); setSlots(null); }}>
              {vets.length > 1 && <option value="">Qualquer um</option>}
              {vets.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          </div>
          <div className="flex items-end">
            <button type="button" className="btn-quiet w-full" onClick={loadSlots} disabled={!serviceId || pending}>Ver horários livres</button>
          </div>
        </div>

        {surgeryBlocked && (
          <p role="alert" className="mt-3 rounded-lg bg-alert/10 px-3 py-2 text-alert">
            {pet ? `${pet.name} não tem liberação cirúrgica válida para essa data.` : "Escolha o pet."} Agende uma avaliação
            pré-cirúrgica ou registre a liberação em Tutores e pets.
          </p>
        )}

        {slots && (
          <div className="mt-4">
            {slots.length === 0 ? (
              <p className="text-ink-soft">Nenhum horário livre nesse dia.</p>
            ) : (
              <fieldset>
                <legend className="label">Horários livres</legend>
                <div className="flex flex-wrap gap-2">
                  {slots.map((s) => (
                    <button
                      key={`${s.vetId}${s.startsAt}`}
                      type="button"
                      aria-pressed={slot === s}
                      onClick={() => setSlot(s)}
                      className={`rounded-lg border px-3 py-1.5 tabular-nums ${slot === s ? "border-ink bg-ink text-paper" : "border-line bg-surface"}`}
                    >
                      {s.label}
                      {vets.length > 1 && !vetId && <span className="ml-1 text-xs opacity-75">{s.vetName.split(" ").slice(-1)}</span>}
                    </button>
                  ))}
                </div>
              </fieldset>
            )}
          </div>
        )}
      </section>

      <section className="space-y-3">
        <div>
          <label htmlFor="notes" className="label">Motivo (opcional)</label>
          <input id="notes" className="field" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />
        </div>
        <button type="button" className="btn-primary" disabled={!tutor || !petId || !slot || surgeryBlocked || pending} onClick={book}>
          {pending ? "Agendando…" : "Agendar"}
        </button>
      </section>
    </div>
  );
}

function NewTutorForm({
  busy,
  onSubmit,
  onCancel,
}: {
  busy: boolean;
  onSubmit: (d: Parameters<typeof createTutorWithPetAction>[0]) => void;
  onCancel: () => void;
}) {
  const [f, setF] = useState({ name: "", phone: "", email: "", petName: "", species: "dog", breed: "", sex: "unknown", birthDate: "", weight: "", consent: false });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF({ ...f, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.value });

  return (
    <form
      className="panel grid gap-3 p-4 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({
          name: f.name,
          phone: f.phone,
          email: f.email || undefined,
          consentConfirmed: f.consent as true,
          pet: {
            name: f.petName,
            species: f.species as "dog",
            breed: f.breed || undefined,
            sex: f.sex as "unknown",
            birthDate: f.birthDate || undefined,
            weightKg: f.weight ? Number(f.weight.replace(",", ".")) : undefined,
          },
        });
      }}
    >
      <div><label className="label" htmlFor="t-name">Nome do tutor</label><input id="t-name" className="field" value={f.name} onChange={set("name")} required /></div>
      <div><label className="label" htmlFor="t-phone">Celular</label><input id="t-phone" type="tel" className="field" value={f.phone} onChange={set("phone")} required /></div>
      <div className="sm:col-span-2"><label className="label" htmlFor="t-email">E-mail (opcional)</label><input id="t-email" type="email" className="field" value={f.email} onChange={set("email")} /></div>
      <div><label className="label" htmlFor="p-name">Nome do pet</label><input id="p-name" className="field" value={f.petName} onChange={set("petName")} required /></div>
      <div>
        <label className="label" htmlFor="p-species">Espécie</label>
        <select id="p-species" className="field" value={f.species} onChange={set("species")}>
          {Object.entries(SPECIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      <div><label className="label" htmlFor="p-breed">Raça</label><input id="p-breed" className="field" value={f.breed} onChange={set("breed")} /></div>
      <div>
        <label className="label" htmlFor="p-sex">Sexo</label>
        <select id="p-sex" className="field" value={f.sex} onChange={set("sex")}>
          <option value="unknown">Não informado</option><option value="male">Macho</option><option value="female">Fêmea</option>
        </select>
      </div>
      <div><label className="label" htmlFor="p-birth">Nascimento</label><input id="p-birth" type="date" className="field" value={f.birthDate} onChange={set("birthDate")} /></div>
      <div><label className="label" htmlFor="p-weight">Peso (kg)</label><input id="p-weight" inputMode="decimal" className="field" value={f.weight} onChange={set("weight")} /></div>
      <label className="flex items-start gap-2 text-sm sm:col-span-2">
        <input type="checkbox" className="mt-1 size-4 accent-collar" checked={f.consent} onChange={set("consent")} required />
        O tutor foi informado do aviso de privacidade e concordou com o uso dos dados para agendamentos e lembretes.
      </label>
      <div className="flex gap-2 sm:col-span-2">
        <button type="submit" className="btn-primary" disabled={busy || !f.consent}>Cadastrar</button>
        <button type="button" className="btn-quiet" onClick={onCancel}>Voltar</button>
      </div>
    </form>
  );
}
