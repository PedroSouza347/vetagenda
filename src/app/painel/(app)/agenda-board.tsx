"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { formatPhoneBR } from "@/lib/util/phone";
import { rescheduleAppointmentAction, setAppointmentStatusAction } from "./actions";

export interface AgendaColumn {
  key: string;
  label: string;
  date: string;
  vetId: string;
  color: string;
}

export interface AgendaItem {
  id: string;
  columnKey: string;
  vetId: string;
  date: string;
  startMin: number;
  endMin: number;
  bufferBeforeMin: number;
  bufferAfterMin: number;
  petName: string;
  serviceName: string;
  category: string;
  timeLabel: string;
  status: string;
  source: string;
  tutorName: string;
  tutorPhone: string;
  notes: string | null;
}

export interface AgendaShade {
  columnKey: string;
  kind: "open" | "blocked" | "external";
  ranges: Array<{ start: number; end: number }>;
  label?: string;
}

const PX_PER_MIN = 1.4;
const SNAP = 15;

const STATUS: Record<string, { label: string; className: string }> = {
  pending: { label: "Aguardando confirmação", className: "border-dashed" },
  confirmed: { label: "Confirmado", className: "" },
  completed: { label: "Realizado", className: "opacity-60" },
  no_show: { label: "Não compareceu", className: "opacity-50 line-through" },
};

const SOURCE: Record<string, string> = {
  assistant_web: "assistente (site)",
  assistant_voice: "assistente (voz)",
  whatsapp: "WhatsApp",
  dashboard: "painel",
};

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export function AgendaBoard({
  columns,
  items: initialItems,
  shades,
  startHour,
  endHour,
}: {
  columns: AgendaColumn[];
  items: AgendaItem[];
  shades: AgendaShade[];
  startHour: number;
  endHour: number;
}) {
  const router = useRouter();
  const [items, setItems] = useState(initialItems);
  const [selected, setSelected] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const [dragOffset, setDragOffset] = useState(0);
  const [dropPreview, setDropPreview] = useState<{ col: string; min: number } | null>(null);

  useEffect(() => setItems(initialItems), [initialItems]);

  const top = startHour * 60;
  const height = (endHour - startHour) * 60 * PX_PER_MIN;
  const hours = Array.from({ length: endHour - startHour }, (_, i) => startHour + i);
  const current = items.find((i) => i.id === selected) ?? null;

  const byColumn = useMemo(() => {
    const m = new Map<string, AgendaItem[]>();
    for (const i of items) m.set(i.columnKey, [...(m.get(i.columnKey) ?? []), i]);
    return m;
  }, [items]);

  function minuteAt(e: React.DragEvent, el: HTMLElement) {
    const y = e.clientY - el.getBoundingClientRect().top;
    const raw = top + y / PX_PER_MIN - dragOffset;
    return Math.max(0, Math.min(24 * 60 - SNAP, Math.round(raw / SNAP) * SNAP));
  }

  function move(item: AgendaItem, col: AgendaColumn, minutes: number) {
    if (col.key === item.columnKey && minutes === item.startMin) return;
    const before = items;
    const duration = item.endMin - item.startMin;
    // Optimistic move; reverted if the server refuses (overlap, room, block).
    setItems((list) =>
      list.map((i) =>
        i.id === item.id
          ? { ...i, columnKey: col.key, vetId: col.vetId, date: col.date, startMin: minutes, endMin: minutes + duration, timeLabel: `${hhmm(minutes)}–${hhmm(minutes + duration)}` }
          : i,
      ),
    );
    setMessage(null);
    startTransition(async () => {
      const res = await rescheduleAppointmentAction({ appointmentId: item.id, date: col.date, minutes, vetId: col.vetId });
      if (res.ok) {
        setMessage({ kind: "ok", text: `${item.petName} remarcado para ${res.data?.label}.` });
        router.refresh();
      } else {
        setItems(before);
        setMessage({ kind: "error", text: `Não foi possível remarcar: ${res.error}` });
      }
    });
  }

  function changeStatus(item: AgendaItem, status: "confirmed" | "completed" | "no_show" | "cancelled") {
    if (status === "cancelled" && !window.confirm(`Cancelar o agendamento de ${item.petName}?`)) return;
    startTransition(async () => {
      const res = await setAppointmentStatusAction({ appointmentId: item.id, status });
      if (res.ok) {
        setMessage({ kind: "ok", text: status === "cancelled" ? "Agendamento cancelado." : "Status atualizado." });
        if (status === "cancelled") setSelected(null);
        router.refresh();
      } else {
        setMessage({ kind: "error", text: res.error });
      }
    });
  }

  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_20rem]">
      <div>
        {message && (
          <p role="status" className={`mb-3 rounded-lg px-3 py-2 font-semibold ${message.kind === "ok" ? "bg-ok/10 text-ok" : "bg-alert/10 text-alert"}`}>
            {message.text}
          </p>
        )}
        <p className="mb-2 text-sm text-ink-soft">Arraste um agendamento para remarcar. Áreas listradas estão fora do expediente ou bloqueadas.</p>
        <div className="panel overflow-x-auto" aria-busy={pending}>
          <div className="grid min-w-max" style={{ gridTemplateColumns: `3.5rem repeat(${columns.length}, minmax(11rem, 1fr))` }}>
            <div className="sticky left-0 z-20 border-b border-line bg-surface" />
            {columns.map((c) => (
              <div key={c.key} className="border-b border-l border-line px-3 py-2 font-bold" style={{ boxShadow: `inset 0 3px 0 ${c.color}` }}>
                {c.label}
              </div>
            ))}

            {/* Time ruler */}
            <div className="sticky left-0 z-20 bg-surface" style={{ height }}>
              {hours.map((h) => (
                <div key={h} className="relative border-t border-line text-right text-xs text-ink-soft" style={{ height: 60 * PX_PER_MIN }}>
                  <span className="absolute -top-2 right-2 bg-surface px-1 tabular-nums">{hhmm(h * 60)}</span>
                </div>
              ))}
            </div>

            {columns.map((col) => {
              const colShades = shades.filter((s) => s.columnKey === col.key);
              const open = colShades.filter((s) => s.kind === "open").flatMap((s) => s.ranges);
              return (
                <div
                  key={col.key}
                  className="relative border-l border-line"
                  style={{ height, background: "repeating-linear-gradient(135deg, #eef1ed 0 6px, #f7f9f6 6px 12px)" }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDropPreview({ col: col.key, min: minuteAt(e, e.currentTarget) });
                  }}
                  onDragLeave={() => setDropPreview(null)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDropPreview(null);
                    const item = items.find((i) => i.id === e.dataTransfer.getData("text/plain"));
                    if (item) move(item, col, minuteAt(e, e.currentTarget));
                  }}
                >
                  {/* Working hours (white) over the striped background */}
                  {open.map((r, i) => (
                    <div key={`o${i}`} className="absolute inset-x-0 bg-surface" style={{ top: (r.start - top) * PX_PER_MIN, height: (r.end - r.start) * PX_PER_MIN }} />
                  ))}
                  {hours.map((h) => (
                    <div key={h} className="pointer-events-none absolute inset-x-0 border-t border-line/70" style={{ top: (h * 60 - top) * PX_PER_MIN }} />
                  ))}
                  {colShades
                    .filter((s) => s.kind !== "open")
                    .flatMap((s) =>
                      s.ranges.map((r, i) => (
                        <div
                          key={`${s.kind}${i}${r.start}`}
                          className={`absolute inset-x-0 px-2 py-1 text-xs ${s.kind === "external" ? "bg-collar/15 text-collar" : "bg-alert/10 text-alert"}`}
                          style={{ top: (Math.max(r.start, top) - top) * PX_PER_MIN, height: (Math.min(r.end, endHour * 60) - Math.max(r.start, top)) * PX_PER_MIN }}
                        >
                          {s.label ?? "Bloqueado"}
                        </div>
                      )),
                    )}

                  {dropPreview?.col === col.key && (
                    <div className="pointer-events-none absolute inset-x-1 z-10 border-t-2 border-collar" style={{ top: (dropPreview.min - top) * PX_PER_MIN }}>
                      <span className="rounded bg-collar px-1 text-xs text-white">{hhmm(dropPreview.min)}</span>
                    </div>
                  )}

                  {(byColumn.get(col.key) ?? []).map((item) => {
                    const st = STATUS[item.status] ?? STATUS.confirmed!;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData("text/plain", item.id);
                          e.dataTransfer.effectAllowed = "move";
                          const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
                          setDragOffset(Math.round(y / PX_PER_MIN));
                        }}
                        onDragEnd={() => setDropPreview(null)}
                        onClick={() => setSelected(item.id)}
                        aria-label={`${item.timeLabel}, ${item.petName}, ${item.serviceName}, ${st.label}`}
                        className={`absolute inset-x-1 z-[5] cursor-grab overflow-hidden rounded-md border-2 bg-surface px-2 py-1 text-left text-sm leading-tight active:cursor-grabbing ${st.className} ${selected === item.id ? "ring-2 ring-collar" : ""}`}
                        style={{
                          top: (item.startMin - top) * PX_PER_MIN,
                          height: Math.max(22, (item.endMin - item.startMin) * PX_PER_MIN),
                          borderColor: col.color,
                          boxShadow: `inset 4px 0 0 ${col.color}`,
                        }}
                      >
                        <span className="block font-bold">{item.petName}</span>
                        <span className="block text-ink-soft">
                          {item.timeLabel} {item.serviceName}
                        </span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <aside className="panel h-fit p-4 xl:sticky xl:top-6" aria-label="Detalhes do agendamento">
        {current ? (
          <AppointmentDetails
            item={current}
            columns={columns}
            busy={pending}
            onStatus={(s) => changeStatus(current, s)}
            onMove={(col, minutes) => move(current, col, minutes)}
          />
        ) : (
          <p className="text-ink-soft">Selecione um agendamento para ver detalhes, mudar o status ou remarcar sem arrastar.</p>
        )}
      </aside>
    </div>
  );
}

function AppointmentDetails({
  item,
  columns,
  busy,
  onStatus,
  onMove,
}: {
  item: AgendaItem;
  columns: AgendaColumn[];
  busy: boolean;
  onStatus: (s: "confirmed" | "completed" | "no_show" | "cancelled") => void;
  onMove: (col: AgendaColumn, minutes: number) => void;
}) {
  const [col, setCol] = useState(item.columnKey);
  const [time, setTime] = useState(hhmm(item.startMin));
  useEffect(() => {
    setCol(item.columnKey);
    setTime(hhmm(item.startMin));
  }, [item.columnKey, item.startMin]);

  const status = STATUS[item.status]?.label ?? item.status;
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-2xl font-bold">{item.petName}</h2>
        <p>{item.serviceName}</p>
        <p className="tabular-nums text-ink-soft">{item.timeLabel}</p>
        {(item.bufferBeforeMin > 0 || item.bufferAfterMin > 0) && (
          <p className="text-sm text-ink-soft">
            Intervalo reservado: {item.bufferBeforeMin} min antes e {item.bufferAfterMin} min depois
          </p>
        )}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="font-semibold">Tutor</dt>
        <dd>{item.tutorName}</dd>
        <dt className="font-semibold">Telefone</dt>
        <dd>
          <a href={`tel:${item.tutorPhone}`}>{formatPhoneBR(item.tutorPhone)}</a>
        </dd>
        <dt className="font-semibold">Status</dt>
        <dd>{status}</dd>
        <dt className="font-semibold">Origem</dt>
        <dd>{SOURCE[item.source] ?? item.source}</dd>
        {item.notes && (
          <>
            <dt className="font-semibold">Motivo</dt>
            <dd>{item.notes}</dd>
          </>
        )}
      </dl>
      <div className="flex flex-wrap gap-2">
        {item.status === "pending" && (
          <button type="button" className="btn-primary" disabled={busy} onClick={() => onStatus("confirmed")}>
            Confirmar
          </button>
        )}
        {(item.status === "pending" || item.status === "confirmed") && (
          <>
            <button type="button" className="btn-quiet" disabled={busy} onClick={() => onStatus("completed")}>
              Marcar como realizado
            </button>
            <button type="button" className="btn-quiet" disabled={busy} onClick={() => onStatus("no_show")}>
              Não compareceu
            </button>
            <button type="button" className="btn-danger" disabled={busy} onClick={() => onStatus("cancelled")}>
              Cancelar agendamento
            </button>
          </>
        )}
      </div>
      {(item.status === "pending" || item.status === "confirmed") && (
        <form
          className="space-y-2 border-t border-line pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            const target = columns.find((c) => c.key === col);
            const [h, m] = time.split(":").map(Number);
            if (target && h !== undefined && m !== undefined) onMove(target, h * 60 + m);
          }}
        >
          <p className="font-semibold">Remarcar</p>
          <div className="flex gap-2">
            <label className="sr-only" htmlFor="move-col">
              Coluna
            </label>
            <select id="move-col" className="field" value={col} onChange={(e) => setCol(e.target.value)}>
              {columns.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label}
                </option>
              ))}
            </select>
            <label className="sr-only" htmlFor="move-time">
              Horário
            </label>
            <input id="move-time" type="time" step={900} className="field w-32" value={time} onChange={(e) => setTime(e.target.value)} />
          </div>
          <button type="submit" className="btn-quiet" disabled={busy}>
            Remarcar
          </button>
        </form>
      )}
    </div>
  );
}
