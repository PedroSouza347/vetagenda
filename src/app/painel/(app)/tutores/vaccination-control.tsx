"use client";

import { DateTime } from "luxon";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { addVaccinationAction } from "../actions";

/** Records a vaccine; when a booster date is given, the tutor gets a reminder 7 days before. */
export function VaccinationControl({ petId, today }: { petId: string; today: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ vaccineName: "", appliedOn: today, boosterDueOn: DateTime.fromISO(today).plus({ years: 1 }).toISODate()! });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  if (!open) {
    return (
      <button type="button" className="mt-1 text-sm text-collar underline" onClick={() => setOpen(true)}>
        Registrar vacina
      </button>
    );
  }
  return (
    <form
      className="mt-2 grid gap-2 rounded-lg border border-line p-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await addVaccinationAction({ petId, ...f, boosterDueOn: f.boosterDueOn || undefined });
          if (r.ok) {
            setOpen(false);
            setError(null);
            setF({ ...f, vaccineName: "" });
            router.refresh();
          } else setError(r.error);
        });
      }}
    >
      <label className="text-sm">
        Vacina
        <input className="field py-1" value={f.vaccineName} onChange={(e) => setF({ ...f, vaccineName: e.target.value })} required />
      </label>
      <label className="text-sm">
        Aplicada em
        <input type="date" className="field py-1" max={today} value={f.appliedOn} onChange={(e) => setF({ ...f, appliedOn: e.target.value })} required />
      </label>
      <label className="text-sm">
        Reforço em (opcional)
        <input type="date" className="field py-1" value={f.boosterDueOn} onChange={(e) => setF({ ...f, boosterDueOn: e.target.value })} />
      </label>
      {error && <p role="alert" className="text-sm text-alert">{error}</p>}
      <span className="flex gap-2">
        <button type="submit" className="btn-primary py-1 text-sm" disabled={pending}>Salvar vacina</button>
        <button type="button" className="btn-quiet py-1 text-sm" onClick={() => setOpen(false)}>Cancelar</button>
      </span>
    </form>
  );
}
