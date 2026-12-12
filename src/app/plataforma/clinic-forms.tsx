"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { createClinicAction, saveSubscriptionAction } from "./actions";

const STATUS = { trialing: "Em teste", active: "Ativa", past_due: "Pagamento pendente", cancelled: "Cancelada" } as const;
type Status = keyof typeof STATUS;

interface Clinic { id: string; slug: string; name: string; subscription_plan: string; subscription_status: string; active: boolean }

export function ClinicRow({ clinic }: { clinic: Clinic }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [plan, setPlan] = useState(clinic.subscription_plan);
  const [status, setStatus] = useState(clinic.subscription_status as Status);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  function save(active: boolean) {
    start(async () => {
      const r = await saveSubscriptionAction({ id: clinic.id, plan, status, active });
      setMsg(r.ok ? { ok: true, text: "Salvo." } : { ok: false, text: r.error });
      if (r.ok) router.refresh();
    });
  }

  return (
    <li className="space-y-3 p-4">
      <div>
        <span className="text-lg font-bold">{clinic.name}</span>
        {!clinic.active && <span className="font-semibold text-alert"> (suspensa)</span>}
        <Link href={`/c/${clinic.slug}`} target="_blank" className="block text-sm">/c/{clinic.slug}</Link>
      </div>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); save(clinic.active); }}>
        <div><label className="label" htmlFor={`plan-${clinic.id}`}>Plano</label><input id={`plan-${clinic.id}`} className="field" required maxLength={40} value={plan} onChange={(e) => setPlan(e.target.value)} /></div>
        <div>
          <label className="label" htmlFor={`status-${clinic.id}`}>Assinatura</label>
          <select id={`status-${clinic.id}`} className="field" value={status} onChange={(e) => setStatus(e.target.value as Status)}>
            {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        <button type="submit" className="btn-primary" disabled={pending}>Salvar assinatura</button>
        {clinic.active ? (
          <button
            type="button"
            className="btn-danger"
            disabled={pending}
            aria-label={`Suspender ${clinic.name}`}
            onClick={() => confirm(`Suspender ${clinic.name}? A página pública e o painel saem do ar.`) && save(false)}
          >
            Suspender
          </button>
        ) : (
          <button type="button" className="btn-quiet" disabled={pending} aria-label={`Reativar ${clinic.name}`} onClick={() => save(true)}>Reativar</button>
        )}
        {msg && <p role="status" className={msg.ok ? "text-ok" : "font-semibold text-alert"}>{msg.text}</p>}
      </form>
    </li>
  );
}

const slugify = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

export function NewClinicForm() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [f, setF] = useState({ name: "", slug: "", adminEmail: "" });
  const [error, setError] = useState<string | null>(null);
  const [login, setLogin] = useState<{ email: string; password: string } | null>(null);

  return (
    <form
      className="panel grid gap-3 p-4 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        setLogin(null);
        start(async () => {
          const r = await createClinicAction(f);
          if (!r.ok) return setError(r.error);
          setLogin(r.login ?? null);
          setF({ name: "", slug: "", adminEmail: "" });
          router.refresh();
        });
      }}
    >
      <h2 className="text-2xl font-bold sm:col-span-2">Nova clínica</h2>
      <div><label className="label" htmlFor="n-name">Nome</label><input id="n-name" className="field" required minLength={2} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value, slug: slugify(e.target.value) })} /></div>
      <div><label className="label" htmlFor="n-slug">Endereço da página (/c/…)</label><input id="n-slug" className="field" required pattern="[a-z0-9\-]{3,60}" title="3 a 60 letras minúsculas, números ou hífen" value={f.slug} onChange={(e) => setF({ ...f, slug: e.target.value })} /></div>
      <div className="sm:col-span-2"><label className="label" htmlFor="n-email">E-mail do administrador</label><input id="n-email" type="email" className="field" required value={f.adminEmail} onChange={(e) => setF({ ...f, adminEmail: e.target.value })} /></div>
      <div className="sm:col-span-2"><button type="submit" className="btn-primary" disabled={pending}>Cadastrar clínica</button></div>
      {error && <p role="alert" className="font-semibold text-alert sm:col-span-2">{error}</p>}
      {login && (
        <div role="status" className="sm:col-span-2">
          <p className="font-bold">Clínica cadastrada. Senha temporária, mostrada só agora:</p>
          <p><code>{login.email}</code>, senha <code>{login.password}</code></p>
        </div>
      )}
    </form>
  );
}
