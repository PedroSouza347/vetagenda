"use client";

import { DateTime } from "luxon";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { disconnectGoogleAction } from "../actions";

export interface CalendarConnection {
  vet_id: string;
  google_email: string | null;
  status: string;
  last_error: string | null;
  last_synced_at: string | null;
}

export function GoogleConnectionRow({ vet, connection, timezone }: { vet: { id: string; name: string }; connection?: CalendarConnection; timezone: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const c = connection;
  const synced = c?.last_synced_at ? DateTime.fromISO(c.last_synced_at, { zone: timezone }).toFormat("dd/MM 'às' HH:mm") : null;

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 p-3">
      <span>
        <strong>{vet.name}</strong>
        <span className={`block text-sm ${c?.status === "revoked" || c?.status === "error" ? "font-semibold text-alert" : "text-ink-soft"}`}>
          {!c && "Não conectado"}
          {c?.status === "active" && `Conectado a ${c.google_email ?? "Google"}${synced ? `. Sincronizado em ${synced}` : ""}`}
          {c?.status === "revoked" && "O acesso foi revogado no Google. Conecte de novo para voltar a sincronizar."}
          {c?.status === "error" && `Erro na sincronização: ${c.last_error ?? "desconhecido"}`}
        </span>
      </span>
      <span className="flex gap-2">
        <a className="btn-quiet no-underline" href={`/api/integrations/google/start?vet=${vet.id}`}>
          {c ? "Conectar de novo" : "Conectar Google Agenda"}
        </a>
        {c && (
          <button
            type="button"
            className="btn-danger"
            disabled={pending}
            onClick={() => {
              if (!window.confirm(`Desconectar a Google Agenda de ${vet.name}? Os horários ocupados do Google deixam de bloquear a agenda.`)) return;
              start(async () => {
                const r = await disconnectGoogleAction(vet.id);
                if (r.ok) router.refresh();
                else window.alert(r.error);
              });
            }}
          >
            Desconectar
          </button>
        )}
      </span>
    </li>
  );
}

const GOOGLE_MESSAGES: Record<string, { ok: boolean; text: string }> = {
  conectado: { ok: true, text: "Google Agenda conectada. Os agendamentos vão aparecer lá em instantes." },
  cancelado: { ok: false, text: "A conexão foi cancelada no Google." },
  invalido: { ok: false, text: "O link de conexão expirou ou não é válido. Tente de novo." },
  "permissao-agenda": { ok: false, text: "É preciso permitir o acesso à agenda na tela do Google." },
  "sem-refresh": { ok: false, text: "O Google não liberou acesso contínuo. Remova o VetAgenda em myaccount.google.com/permissions e conecte de novo." },
  "nao-configurado": { ok: false, text: "A integração com o Google ainda não foi configurada no servidor (GOOGLE_CLIENT_ID)." },
  erro: { ok: false, text: "Não foi possível conectar agora. Tente de novo em alguns minutos." },
};

export function GoogleResultBanner({ code }: { code?: string }) {
  const m = code ? GOOGLE_MESSAGES[code] : undefined;
  if (!m) return null;
  return (
    <p role="status" className={`mb-4 rounded-lg px-3 py-2 font-semibold ${m.ok ? "bg-ok/10 text-ok" : "bg-alert/10 text-alert"}`}>
      {m.text}
    </p>
  );
}
