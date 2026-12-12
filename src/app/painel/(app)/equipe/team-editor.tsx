"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { grantAccessAction, resetPasswordAction, revokeAccessAction, saveRoomAction, saveVetAction, type TeamResult } from "./actions";

interface Vet { id: string; name: string; crmv: string | null; email: string | null; color: string; active: boolean; user_id: string | null }
interface Room { id: string; name: string; type: string; active: boolean }
interface Person { userId: string; role: string; email: string; self: boolean }

const ROOM_TYPES = { consult_room: "Consultório", surgery_room: "Centro cirúrgico", imaging_room: "Sala de imagem", hospital_bed: "Leito" } as const;
const ROLES: Record<string, string> = { clinic_admin: "Administrador", veterinarian: "Veterinário", staff: "Recepção" };

type VetForm = { id?: string; name: string; crmv: string; email: string; color: string; active: boolean };
type RoomForm = { id?: string; name: string; type: keyof typeof ROOM_TYPES; active: boolean };
type Section = "vet" | "room" | "access";

export function TeamEditor({ vets, rooms, people }: { vets: Vet[]; rooms: Room[]; people: Person[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [vet, setVet] = useState<VetForm | null>(null);
  const [room, setRoom] = useState<RoomForm | null>(null);
  const [access, setAccess] = useState<{ email: string; role: "staff" | "clinic_admin" }>({ email: "", role: "staff" });
  const [login, setLogin] = useState<{ email: string; password: string } | null>(null);
  const [error, setError] = useState<{ where: Section; text: string } | null>(null);

  function run(where: Section, action: () => Promise<TeamResult>, done?: () => void) {
    setError(null);
    setLogin(null);
    start(async () => {
      const r = await action();
      if (!r.ok) return setError({ where, text: r.error });
      if (r.login) setLogin(r.login);
      done?.();
      router.refresh();
    });
  }
  const problem = (where: Section) => error?.where === where && <p role="alert" className="font-semibold text-alert sm:col-span-2">{error.text}</p>;

  return (
    <div className="space-y-10">
      <section aria-labelledby="vets" className="space-y-3">
        <h2 id="vets" className="text-2xl font-bold">Veterinários</h2>
        <p className="max-w-prose text-ink-soft">
          Depois de adicionar alguém, defina o expediente em <Link href="/painel/horarios">Horários</Link> e quem atende cada
          serviço em <Link href="/painel/servicos">Serviços</Link>. Sem isso, nenhum horário é oferecido.
        </p>
        <ul className="panel divide-y divide-line">
          {vets.map((v) => (
            <li key={v.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-3">
              <span aria-hidden className="size-4 rounded-full" style={{ background: v.color }} />
              <span className="min-w-40 flex-1">
                <span className="font-bold">{v.name}</span>
                {!v.active && <span className="text-ink-soft"> (inativo)</span>}
                <span className="block text-sm text-ink-soft">{v.crmv ?? "CRMV não informado"}</span>
              </span>
              <button
                type="button"
                className="btn-quiet"
                aria-label={`Editar ${v.name}`}
                onClick={() => {
                  setError(null);
                  setVet({ id: v.id, name: v.name, crmv: v.crmv ?? "", email: v.email ?? "", color: v.color, active: v.active });
                }}
              >
                Editar
              </button>
              {!v.user_id && v.active && v.email && (
                <button
                  type="button"
                  className="btn-quiet"
                  disabled={pending}
                  aria-label={`Criar acesso para ${v.name}`}
                  onClick={() => run("access", () => grantAccessAction({ role: "veterinarian", email: v.email!, vetId: v.id }))}
                >
                  Criar acesso
                </button>
              )}
              {!v.user_id && v.active && !v.email && <span className="text-sm text-ink-soft">Informe o e-mail para criar acesso</span>}
            </li>
          ))}
          {vets.length === 0 && <li className="p-3 text-ink-soft">Adicione o primeiro veterinário para começar a agendar.</li>}
        </ul>
        {vet ? (
          <form
            className="panel grid gap-3 p-4 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              run("vet", () => saveVetAction(vet), () => setVet(null));
            }}
          >
            <h3 className="text-xl font-bold sm:col-span-2">{vet.id ? "Editar veterinário" : "Novo veterinário"}</h3>
            <div><label className="label" htmlFor="v-name">Nome</label><input id="v-name" className="field" required minLength={2} value={vet.name} onChange={(e) => setVet({ ...vet, name: e.target.value })} /></div>
            <div><label className="label" htmlFor="v-crmv">CRMV</label><input id="v-crmv" className="field" placeholder="CRMV-SP 12345" value={vet.crmv} onChange={(e) => setVet({ ...vet, crmv: e.target.value })} /></div>
            <div><label className="label" htmlFor="v-email">E-mail</label><input id="v-email" type="email" className="field" value={vet.email} onChange={(e) => setVet({ ...vet, email: e.target.value })} /></div>
            <div><label className="label" htmlFor="v-color">Cor na agenda</label><input id="v-color" type="color" className="h-11 w-20" value={vet.color} onChange={(e) => setVet({ ...vet, color: e.target.value })} /></div>
            <label className="flex items-center gap-2 sm:col-span-2"><input type="checkbox" className="size-4 accent-collar" checked={vet.active} onChange={(e) => setVet({ ...vet, active: e.target.checked })} />Ativo na agenda</label>
            <div className="flex gap-2 sm:col-span-2">
              <button type="submit" className="btn-primary" disabled={pending}>Salvar veterinário</button>
              <button type="button" className="btn-quiet" onClick={() => setVet(null)}>Fechar</button>
            </div>
            {problem("vet")}
          </form>
        ) : (
          <button type="button" className="btn-primary" onClick={() => { setError(null); setVet({ name: "", crmv: "", email: "", color: "#0f766e", active: true }); }}>
            Adicionar veterinário
          </button>
        )}
      </section>

      <section aria-labelledby="access" className="space-y-3">
        <h2 id="access" className="text-2xl font-bold">Acessos ao painel</h2>
        <p className="max-w-prose text-ink-soft">Recepção agenda e cuida dos tutores. Administrador também altera serviços, equipe e integrações.</p>
        {login && (
          <div role="status" className="panel p-4">
            <p className="font-bold">Senha temporária, mostrada só agora</p>
            <p>E-mail: <code>{login.email}</code></p>
            <p>Senha: <code>{login.password}</code></p>
            <p className="text-sm text-ink-soft">Envie para a pessoa e peça para trocar em Minha conta.</p>
          </div>
        )}
        {problem("access")}
        <ul className="panel divide-y divide-line">
          {people.map((p) => (
            <li key={p.userId} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-3">
              <span className="min-w-40 flex-1">
                <span className="break-all font-bold">{p.email}</span>
                <span className="block text-sm text-ink-soft">{ROLES[p.role]}{p.self ? ", você" : ""}</span>
              </span>
              {!p.self && (
                <>
                  <button
                    type="button"
                    className="btn-quiet"
                    disabled={pending}
                    aria-label={`Gerar nova senha para ${p.email}`}
                    onClick={() => confirm(`Gerar uma nova senha para ${p.email}? A atual deixa de funcionar.`) && run("access", () => resetPasswordAction(p.userId))}
                  >
                    Nova senha
                  </button>
                  <button
                    type="button"
                    className="btn-danger"
                    disabled={pending}
                    aria-label={`Remover acesso de ${p.email}`}
                    onClick={() => confirm(`Remover o acesso de ${p.email}?`) && run("access", () => revokeAccessAction(p.userId))}
                  >
                    Remover acesso
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            run("access", () => grantAccessAction(access), () => setAccess({ ...access, email: "" }));
          }}
        >
          <div className="min-w-60 flex-1"><label className="label" htmlFor="a-email">E-mail</label><input id="a-email" type="email" required className="field" value={access.email} onChange={(e) => setAccess({ ...access, email: e.target.value })} /></div>
          <div>
            <label className="label" htmlFor="a-role">Perfil</label>
            <select id="a-role" className="field" value={access.role} onChange={(e) => setAccess({ ...access, role: e.target.value as "staff" })}>
              <option value="staff">Recepção</option>
              <option value="clinic_admin">Administrador</option>
            </select>
          </div>
          <button type="submit" className="btn-primary" disabled={pending}>Criar acesso</button>
        </form>
      </section>

      <section aria-labelledby="rooms" className="space-y-3">
        <h2 id="rooms" className="text-2xl font-bold">Salas e leitos</h2>
        <p className="max-w-prose text-ink-soft">
          Cadastre cada sala e cada leito. A quantidade limita quantos atendimentos e internações acontecem ao mesmo tempo.
        </p>
        <ul className="panel divide-y divide-line">
          {rooms.map((r) => (
            <li key={r.id} className="flex items-center gap-4 p-3">
              <span className="flex-1">
                <span className="font-bold">{r.name}</span>
                {!r.active && <span className="text-ink-soft"> (inativo)</span>}
                <span className="block text-sm text-ink-soft">{ROOM_TYPES[r.type as RoomForm["type"]]}</span>
              </span>
              <button type="button" className="btn-quiet" aria-label={`Editar ${r.name}`} onClick={() => { setError(null); setRoom({ id: r.id, name: r.name, type: r.type as RoomForm["type"], active: r.active }); }}>
                Editar
              </button>
            </li>
          ))}
          {rooms.length === 0 && <li className="p-3 text-ink-soft">Nenhuma sala cadastrada.</li>}
        </ul>
        {room ? (
          <form
            className="panel grid gap-3 p-4 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              run("room", () => saveRoomAction(room), () => setRoom(null));
            }}
          >
            <h3 className="text-xl font-bold sm:col-span-2">{room.id ? "Editar sala ou leito" : "Nova sala ou leito"}</h3>
            <div><label className="label" htmlFor="r-name">Nome</label><input id="r-name" className="field" required value={room.name} onChange={(e) => setRoom({ ...room, name: e.target.value })} /></div>
            <div>
              <label className="label" htmlFor="r-type">Tipo</label>
              <select id="r-type" className="field" disabled={!!room.id} value={room.type} onChange={(e) => setRoom({ ...room, type: e.target.value as RoomForm["type"] })}>
                {Object.entries(ROOM_TYPES).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select>
            </div>
            <label className="flex items-center gap-2 sm:col-span-2"><input type="checkbox" className="size-4 accent-collar" checked={room.active} onChange={(e) => setRoom({ ...room, active: e.target.checked })} />Disponível para uso</label>
            <div className="flex gap-2 sm:col-span-2">
              <button type="submit" className="btn-primary" disabled={pending}>Salvar sala ou leito</button>
              <button type="button" className="btn-quiet" onClick={() => setRoom(null)}>Fechar</button>
            </div>
            {problem("room")}
          </form>
        ) : (
          <button type="button" className="btn-primary" onClick={() => { setError(null); setRoom({ name: "", type: "consult_room", active: true }); }}>
            Adicionar sala ou leito
          </button>
        )}
      </section>
    </div>
  );
}
