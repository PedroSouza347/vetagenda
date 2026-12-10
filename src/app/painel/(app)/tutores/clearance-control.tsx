"use client";

import { DateTime } from "luxon";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { setSurgeryClearanceAction } from "../actions";

export function ClearanceControl({ petId, cleared, today }: { petId: string; cleared: boolean; today: string }) {
  const router = useRouter();
  const [until, setUntil] = useState(DateTime.fromISO(today).plus({ days: 30 }).toISODate()!);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const run = (value: string | null) =>
    start(async () => {
      const r = await setSurgeryClearanceAction({ petId, until: value });
      if (r.ok) {
        setError(null);
        router.refresh();
      } else setError(r.error);
    });

  return (
    <div className="mt-1 flex flex-wrap items-center gap-2">
      <label className="sr-only" htmlFor={`until-${petId}`}>Liberado até</label>
      <input id={`until-${petId}`} type="date" min={today} className="field w-40 py-1" value={until} onChange={(e) => setUntil(e.target.value)} />
      <button type="button" className="btn-quiet py-1 text-sm" disabled={pending} onClick={() => run(until)}>
        {cleared ? "Atualizar liberação" : "Liberar para cirurgia"}
      </button>
      {cleared && (
        <button type="button" className="text-sm text-alert underline" disabled={pending} onClick={() => run(null)}>
          Revogar
        </button>
      )}
      {error && <p role="alert" className="w-full text-alert">{error}</p>}
    </div>
  );
}
