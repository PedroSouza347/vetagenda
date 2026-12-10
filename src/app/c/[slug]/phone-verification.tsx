"use client";

import Link from "next/link";
import { useId, useState } from "react";

interface Props {
  slug: string;
  onVerified: (maskedPhone: string) => void;
  onCancel?: () => void;
}

/** Two-step phone confirmation: number + privacy consent, then the SMS code. */
export function PhoneVerification({ slug, onVerified, onCancel }: Props) {
  const id = useId();
  const [step, setStep] = useState<"phone" | "code">("phone");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function post(path: string, body: unknown) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/c/${slug}/verify/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Não foi possível continuar.");
      return data;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível continuar.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function sendCode(e: React.FormEvent) {
    e.preventDefault();
    if (await post("start", { phone, consent })) setStep("code");
  }

  async function checkCode(e: React.FormEvent) {
    e.preventDefault();
    const data = await post("check", { phone, code });
    if (data?.verified) onVerified(data.phone);
  }

  return (
    <div className="rounded-lg border border-collar/40 bg-collar/5 p-4">
      {step === "phone" ? (
        <form onSubmit={sendCode} className="space-y-3">
          <p className="font-bold">Confirme seu celular para agendar</p>
          <div>
            <label htmlFor={`${id}-phone`} className="label">
              Celular com DDD
            </label>
            <input
              id={`${id}-phone`}
              className="field"
              type="tel"
              inputMode="tel"
              autoComplete="tel-national"
              placeholder="(11) 98888-7777"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              required
            />
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1 size-4 accent-collar"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              required
            />
            <span>
              Li e aceito o{" "}
              <Link href={`/c/${slug}/privacidade`} target="_blank">
                aviso de privacidade
              </Link>
              . Meus dados serão usados só para agendamentos e lembretes.
            </span>
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="btn-primary" disabled={busy || !consent}>
              {busy ? "Enviando…" : "Enviar código por SMS"}
            </button>
            {onCancel && (
              <button type="button" className="btn-quiet" onClick={onCancel}>
                Agora não
              </button>
            )}
          </div>
        </form>
      ) : (
        <form onSubmit={checkCode} className="space-y-3">
          <p className="font-bold">Digite o código que enviamos para {phone}</p>
          <div>
            <label htmlFor={`${id}-code`} className="label">
              Código
            </label>
            <input
              id={`${id}-code`}
              className="field max-w-40 text-center text-xl tracking-widest"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={10}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              required
              autoFocus
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="btn-primary" disabled={busy || code.length < 4}>
              {busy ? "Confirmando…" : "Confirmar"}
            </button>
            <button type="button" className="btn-quiet" onClick={() => setStep("phone")}>
              Trocar número
            </button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm font-semibold text-alert">
          {error}
        </p>
      )}
    </div>
  );
}
