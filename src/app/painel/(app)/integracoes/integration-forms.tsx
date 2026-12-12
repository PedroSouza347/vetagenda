"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { saveClinicSettingsAction, saveWhatsAppAction } from "../actions";

function Status({ msg }: { msg: { ok: boolean; text: string } | null }) {
  return msg ? <p role="status" className={msg.ok ? "text-ok" : "font-semibold text-alert"}>{msg.text}</p> : null;
}

export function ClinicSettingsForm({ initial }: { initial: Parameters<typeof saveClinicSettingsAction>[0] }) {
  const router = useRouter();
  const [f, setF] = useState(initial);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const set = (k: keyof typeof f, num = false) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setF({ ...f, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : num ? Number(e.target.value) : e.target.value });

  return (
    <form
      className="panel grid gap-3 p-4 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await saveClinicSettingsAction(f);
          setMsg(r.ok ? { ok: true, text: "Configurações salvas." } : { ok: false, text: r.error });
          if (r.ok) router.refresh();
        });
      }}
    >
      <div><label className="label" htmlFor="c-phone">Telefone</label><input id="c-phone" className="field" value={f.phone} onChange={set("phone")} /></div>
      <div><label className="label" htmlFor="c-email">E-mail</label><input id="c-email" type="email" className="field" value={f.email} onChange={set("email")} /></div>
      <div className="sm:col-span-2"><label className="label" htmlFor="c-addr">Endereço</label><input id="c-addr" className="field" value={f.address} onChange={set("address")} /></div>
      <div className="sm:col-span-2"><label className="label" htmlFor="c-about">Apresentação na página pública</label><textarea id="c-about" rows={2} className="field" value={f.about} onChange={set("about")} /></div>
      <div><label className="label" htmlFor="c-tz">Fuso horário</label><input id="c-tz" className="field" value={f.timezone} onChange={set("timezone")} /></div>
      <div><label className="label" htmlFor="c-step">Intervalo entre horários (min)</label><input id="c-step" type="number" min={5} max={120} className="field" value={f.slotStepMinutes} onChange={set("slotStepMinutes", true)} /></div>
      <div><label className="label" htmlFor="c-lead">Antecedência mínima para agendar (min)</label><input id="c-lead" type="number" min={0} className="field" value={f.minBookingLeadMinutes} onChange={set("minBookingLeadMinutes", true)} /></div>
      <div><label className="label" htmlFor="c-cancel">Antecedência mínima para cancelar pelo assistente (min)</label><input id="c-cancel" type="number" min={0} className="field" value={f.minCancelNoticeMinutes} onChange={set("minCancelNoticeMinutes", true)} /></div>
      <div className="sm:col-span-2">
        <label className="label" htmlFor="c-rem">Lembretes (horas antes, separadas por vírgula; use ponto para meia hora, como 1.5)</label>
        <input id="c-rem" className="field max-w-60" value={f.reminderOffsetsHours} onChange={set("reminderOffsetsHours")} />
      </div>
      <label className="flex items-center gap-2 sm:col-span-2">
        <input type="checkbox" className="size-4 accent-collar" checked={f.autoConfirm} onChange={set("autoConfirm")} />
        Confirmar automaticamente os agendamentos feitos pelo assistente
      </label>
      <label className="flex items-center gap-2 sm:col-span-2">
        <input type="checkbox" className="size-4 accent-collar" checked={f.notifyOnConfirmation} onChange={set("notifyOnConfirmation")} />
        Avisar o tutor quando um agendamento é confirmado ou remarcado
      </label>
      <div className="flex items-center gap-3 sm:col-span-2">
        <button type="submit" className="btn-primary" disabled={pending}>Salvar configurações</button>
        <Status msg={msg} />
      </div>
    </form>
  );
}

export function WhatsAppForm({
  initial,
  webhookUrl,
}: {
  initial: { enabled: boolean; connected: boolean; displayNumber: string; emailEnabled: boolean; smsEnabled: boolean };
  webhookUrl: string;
}) {
  const router = useRouter();
  const [f, setF] = useState({ ...initial, phoneNumberId: "", businessAccountId: "", accessToken: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });

  return (
    <form
      className="panel space-y-3 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await saveWhatsAppAction({
            enabled: f.enabled,
            phoneNumberId: f.phoneNumberId,
            businessAccountId: f.businessAccountId,
            displayNumber: f.displayNumber,
            accessToken: f.accessToken || undefined,
            emailEnabled: f.emailEnabled,
            smsEnabled: f.smsEnabled,
          });
          setMsg(r.ok ? { ok: true, text: "Canais salvos." } : { ok: false, text: r.error });
          if (r.ok) {
            setF({ ...f, accessToken: "" });
            router.refresh();
          }
        });
      }}
    >
      <p className="text-sm text-ink-soft">
        {initial.connected ? "Token do WhatsApp salvo (criptografado)." : "WhatsApp ainda não conectado."} URL do webhook para
        configurar na Meta: <code className="break-all">{webhookUrl}</code>
      </p>
      <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-collar" checked={f.enabled} onChange={set("enabled")} />Atender pelo WhatsApp</label>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><label className="label" htmlFor="w-num">Número exibido</label><input id="w-num" className="field" value={f.displayNumber} onChange={set("displayNumber")} placeholder="+55 11 99999-0000" /></div>
        <div><label className="label" htmlFor="w-pid">Phone number ID</label><input id="w-pid" className="field" inputMode="numeric" value={f.phoneNumberId} onChange={set("phoneNumberId")} placeholder="Deixe em branco para manter" /></div>
        <div><label className="label" htmlFor="w-waba">WhatsApp Business Account ID</label><input id="w-waba" className="field" inputMode="numeric" value={f.businessAccountId} onChange={set("businessAccountId")} placeholder="Deixe em branco para manter" /></div>
        <div><label className="label" htmlFor="w-token">Token de acesso permanente</label><input id="w-token" type="password" autoComplete="off" className="field" value={f.accessToken} onChange={set("accessToken")} placeholder="Deixe em branco para manter" /></div>
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-collar" checked={f.emailEnabled} onChange={set("emailEnabled")} />Enviar lembretes por e-mail</label>
      <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-collar" checked={f.smsEnabled} onChange={set("smsEnabled")} />Enviar lembretes por SMS</label>
      <div className="flex items-center gap-3">
        <button type="submit" className="btn-primary" disabled={pending}>Salvar canais</button>
        <Status msg={msg} />
      </div>
    </form>
  );
}
