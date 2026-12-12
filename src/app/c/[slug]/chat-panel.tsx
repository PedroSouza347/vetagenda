"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { PhoneVerification } from "./phone-verification";
import { useVoice } from "./use-voice";

interface Message {
  role: "user" | "assistant";
  text: string;
  voice?: boolean;
}

const SUGGESTIONS = ["Quero marcar uma consulta", "Quanto custa a vacina?", "Ver meus agendamentos"];

export function ChatPanel({ slug, clinicName }: { slug: string; clinicName: string }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [ready, setReady] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [verifiedPhone, setVerifiedPhone] = useState<string | null>(null);
  const [showVerification, setShowVerification] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    fetch(`/api/c/${slug}/session`, { method: "POST" })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        setMessages(data.history);
        setVerifiedPhone(data.verified ? data.phone : null);
        setReady(true);
      })
      .catch((e: Error) => setSessionError(e.message || "Não foi possível abrir o chat."));
  }, [slug]);

  useEffect(() => {
    listRef.current?.lastElementChild?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [messages, sending]);

  const voiceRef = useRef<ReturnType<typeof useVoice> | null>(null);

  const send = useCallback(
    async (text: string, modality: "text" | "voice") => {
      const trimmed = text.trim();
      if (!trimmed || sending) return;
      setMessages((m) => [...m, { role: "user", text: trimmed, voice: modality === "voice" }]);
      setInput("");
      setSending(true);
      try {
        const res = await fetch(`/api/c/${slug}/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: trimmed, modality }),
        });
        const data = await res.json();
        const reply: string = res.ok ? data.reply : data.error ?? "Não foi possível enviar. Tente de novo.";
        setMessages((m) => [...m, { role: "assistant", text: reply }]);
        if (res.ok && data.needsVerification) setShowVerification(true);
        if (modality === "voice" || speakReplies) voiceRef.current?.speak(reply);
      } catch {
        setMessages((m) => [...m, { role: "assistant", text: "Sem conexão. Confira sua internet e tente de novo." }]);
      } finally {
        setSending(false);
      }
    },
    [slug, sending, speakReplies],
  );

  const voice = useVoice((text) => {
    setSpeakReplies(true);
    void send(text, "voice");
  });
  voiceRef.current = voice;

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    void send(input, "text");
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send(input, "text");
    }
  }

  function onVerified(masked: string) {
    setVerifiedPhone(masked);
    setShowVerification(false);
    void send("Confirmei meu telefone.", "text");
  }

  // Push-to-talk: hold with mouse/touch, or press Space/Enter to toggle.
  const talkHandlers = {
    onPointerDown: (e: React.PointerEvent) => {
      e.preventDefault();
      voice.start();
    },
    onPointerUp: () => voice.stop(),
    onPointerLeave: () => voice.listening && voice.stop(),
    onKeyDown: (e: React.KeyboardEvent) => {
      if ((e.key === " " || e.key === "Enter") && !e.repeat) {
        e.preventDefault();
        if (voice.listening) voice.stop();
        else voice.start();
      }
    },
  };

  return (
    <div className="panel flex h-[min(78dvh,44rem)] flex-col overflow-hidden shadow-[0_1px_0_var(--color-line)]">
      <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
        <p className="font-display text-lg font-bold">Assistente</p>
        {verifiedPhone ? (
          <p className="text-sm text-ok">Telefone confirmado {verifiedPhone}</p>
        ) : (
          <button type="button" className="text-sm font-semibold text-collar underline" onClick={() => setShowVerification(true)}>
            Confirmar telefone
          </button>
        )}
      </header>

      <ol ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite" aria-label="Conversa">
        {messages.length === 0 && ready && (
          <li className="text-ink-soft">
            <p className="mb-3">
              Olá! Sou o assistente da {clinicName}. Posso marcar consultas, vacinas, exames e cirurgias, e tirar dúvidas
              sobre preços e preparo.
            </p>
            <div className="flex flex-wrap gap-2">
              {SUGGESTIONS.map((s) => (
                <button key={s} type="button" className="btn-quiet text-sm" onClick={() => void send(s, "text")}>
                  {s}
                </button>
              ))}
            </div>
          </li>
        )}
        {messages.map((m, i) => (
          <li key={i} className={m.role === "user" ? "flex justify-end" : "flex justify-start"}>
            <p
              className={
                m.role === "user"
                  ? "max-w-[85%] whitespace-pre-wrap wrap-anywhere rounded-2xl rounded-br-sm bg-ink px-4 py-2 text-paper"
                  : "max-w-[85%] whitespace-pre-wrap wrap-anywhere rounded-2xl rounded-bl-sm bg-paper px-4 py-2"
              }
            >
              <span className="sr-only">{m.role === "user" ? "Você: " : "Assistente: "}</span>
              {m.text}
              {m.voice && <span className="ml-2 text-xs opacity-70">(por voz)</span>}
            </p>
          </li>
        ))}
        {sending && (
          <li className="text-sm text-ink-soft" aria-label="O assistente está respondendo">
            Escrevendo…
          </li>
        )}
      </ol>

      {sessionError && (
        <p role="alert" className="mx-4 mb-2 text-sm font-semibold text-alert">
          {sessionError}
        </p>
      )}

      {showVerification && !verifiedPhone && (
        <div className="max-h-[60%] overflow-y-auto px-4 pb-3">
          <PhoneVerification slug={slug} onVerified={onVerified} onCancel={() => setShowVerification(false)} />
        </div>
      )}

      {(voice.listening || voice.interim) && (
        <p className="mx-4 mb-2 rounded-lg border border-mustard bg-mustard/10 px-3 py-2" aria-live="assertive">
          <span className="font-semibold">{voice.listening ? "Ouvindo: " : "Entendi: "}</span>
          {voice.interim || "…"}
        </p>
      )}
      {voice.error && (
        <p role="alert" className="mx-4 mb-2 text-sm text-alert">
          {voice.error}
        </p>
      )}

      <form onSubmit={onSubmit} className="border-t border-line p-3">
        <div className="flex items-end gap-2">
          <label htmlFor="chat-input" className="sr-only">
            Mensagem
          </label>
          <textarea
            id="chat-input"
            ref={inputRef}
            rows={1}
            className="field max-h-32 min-h-11 flex-1 resize-none"
            placeholder={voice.supported ? "Escreva ou fale" : "Escreva sua mensagem"}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            disabled={!ready}
            maxLength={2000}
          />
          {voice.supported && (
            <button
              type="button"
              {...talkHandlers}
              disabled={!ready || sending}
              aria-pressed={voice.listening}
              aria-label={voice.listening ? "Soltar para enviar" : "Segurar para falar"}
              className={`btn size-11 shrink-0 touch-none select-none p-0 ${voice.listening ? "bg-alert text-white" : "border border-line bg-surface"}`}
            >
              <MicIcon />
            </button>
          )}
          <button type="submit" className="btn-primary h-11 shrink-0" disabled={!ready || sending || !input.trim()}>
            Enviar
          </button>
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm text-ink-soft">
          {voice.supported ? (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                className="size-4 accent-collar"
                checked={speakReplies}
                onChange={(e) => {
                  setSpeakReplies(e.target.checked);
                  if (!e.target.checked) window.speechSynthesis?.cancel();
                }}
              />
              Ler respostas em voz alta
            </label>
          ) : (
            <span>A voz não funciona neste navegador. Use o texto ou abra no Chrome, Edge ou Safari.</span>
          )}
        </div>
      </form>
    </div>
  );
}

function MicIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>
  );
}
