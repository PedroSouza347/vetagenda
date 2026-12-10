"use client";

import { useEffect, useState } from "react";
import { PhoneVerification } from "../phone-verification";

export function MyData({ slug }: { slug: string }) {
  const [phone, setPhone] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch(`/api/c/${slug}/session`, { method: "POST" })
      .then((r) => r.json())
      .then((d) => setPhone(d.verified ? d.phone : null))
      .finally(() => setLoaded(true));
  }, [slug]);

  async function remove(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    const res = await fetch(`/api/c/${slug}/meus-dados`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (res.ok) {
      setStatus({ kind: "ok", text: "Seus dados foram excluídos. Os agendamentos futuros também foram cancelados." });
      setPhone(null);
    } else {
      setStatus({ kind: "error", text: data.error ?? "Não foi possível excluir." });
    }
  }

  if (!loaded) return <p className="text-ink-soft">Carregando…</p>;

  if (!phone) {
    return (
      <>
        {status && <p className={`mb-4 font-semibold ${status.kind === "ok" ? "text-ok" : "text-alert"}`}>{status.text}</p>}
        <PhoneVerification slug={slug} onVerified={setPhone} />
      </>
    );
  }

  return (
    <div className="space-y-8">
      <p>
        Celular confirmado: <strong>{phone}</strong>
      </p>
      <section>
        <h2 className="mb-2 text-2xl font-bold">Baixar meus dados</h2>
        <p className="mb-3">Um arquivo com seu cadastro, pets, agendamentos, consentimentos e conversas.</p>
        <a className="btn-primary no-underline" href={`/api/c/${slug}/meus-dados`} download>
          Baixar arquivo
        </a>
      </section>
      <section>
        <h2 className="mb-2 text-2xl font-bold">Excluir meus dados</h2>
        <p className="mb-3">
          Apaga seu cadastro, seus pets, agendamentos (inclusive os futuros) e conversas nesta clínica. Não dá para
          desfazer.
        </p>
        <form onSubmit={remove} className="space-y-3">
          <div>
            <label htmlFor="confirm" className="label">
              Para confirmar, digite EXCLUIR
            </label>
            <input id="confirm" className="field max-w-60" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />
          </div>
          <button type="submit" className="btn-danger" disabled={busy || confirm !== "EXCLUIR"}>
            {busy ? "Excluindo…" : "Excluir meus dados"}
          </button>
        </form>
        {status && <p role="alert" className={`mt-3 font-semibold ${status.kind === "ok" ? "text-ok" : "text-alert"}`}>{status.text}</p>}
      </section>
    </div>
  );
}
