"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Voice I/O with the browser Web Speech API (pt-BR): live transcription while
 * the tutor holds the button, and spoken replies. Where the API is missing
 * (Firefox, some in-app browsers) `supported` is false and the UI stays on text.
 */

interface RecognitionResult {
  isFinal: boolean;
  0: { transcript: string };
}
interface RecognitionEvent {
  resultIndex: number;
  results: ArrayLike<RecognitionResult>;
}
interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}
type RecognitionCtor = new () => Recognition;

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const ERRORS: Record<string, string> = {
  "not-allowed": "O navegador bloqueou o microfone. Libere o acesso ou continue por texto.",
  "service-not-allowed": "O reconhecimento de voz não está disponível neste navegador. Use o texto.",
  "no-speech": "Não ouvi nada. Segure o botão e fale perto do microfone.",
  network: "Sem conexão para reconhecer a voz. Use o texto.",
  "audio-capture": "Nenhum microfone encontrado. Use o texto.",
};

export function useVoice(onFinalTranscript: (text: string) => void) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [error, setError] = useState<string | null>(null);
  const recognition = useRef<Recognition | null>(null);
  const finalText = useRef("");
  const callback = useRef(onFinalTranscript);
  callback.current = onFinalTranscript;

  useEffect(() => {
    setSupported(recognitionCtor() !== null);
    return () => {
      recognition.current?.abort();
      if (typeof window !== "undefined") window.speechSynthesis?.cancel();
    };
  }, []);

  const start = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor || listening) return;
    window.speechSynthesis?.cancel(); // stop reading the previous reply
    const r = new Ctor();
    r.lang = "pt-BR";
    r.interimResults = true;
    r.continuous = true;
    finalText.current = "";
    setInterim("");
    setError(null);
    r.onresult = (e) => {
      let live = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]!;
        if (res.isFinal) finalText.current += `${res[0].transcript} `;
        else live += res[0].transcript;
      }
      setInterim(`${finalText.current}${live}`.trim());
    };
    r.onerror = (e) => {
      if (e.error !== "aborted") setError(ERRORS[e.error] ?? "Não consegui entender. Tente de novo ou use o texto.");
    };
    r.onend = () => {
      setListening(false);
      const text = finalText.current.trim() || "";
      setInterim("");
      if (text) callback.current(text);
    };
    recognition.current = r;
    r.start();
    setListening(true);
  }, [listening]);

  const stop = useCallback(() => {
    recognition.current?.stop();
  }, []);

  const speak = useCallback((text: string) => {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text.replace(/[*_#`]/g, ""));
    u.lang = "pt-BR";
    const voice = window.speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith("pt-br"));
    if (voice) u.voice = voice;
    window.speechSynthesis.speak(u);
  }, []);

  return { supported, listening, interim, error, start, stop, speak };
}
