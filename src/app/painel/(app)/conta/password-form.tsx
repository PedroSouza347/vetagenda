"use client";

import { useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/browser";

export function PasswordForm() {
  const [pw, setPw] = useState("");
  const [confirm, setConfirm] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="panel space-y-3 p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (pw !== confirm) return setMsg({ ok: false, text: "As senhas não são iguais." });
        setBusy(true);
        const { error } = await supabaseBrowser().auth.updateUser({ password: pw });
        setBusy(false);
        if (error) setMsg({ ok: false, text: "Não foi possível trocar a senha. Use ao menos 10 caracteres e tente de novo." });
        else {
          setMsg({ ok: true, text: "Senha alterada." });
          setPw("");
          setConfirm("");
        }
      }}
    >
      <h2 className="text-xl font-bold">Trocar senha</h2>
      <div>
        <label className="label" htmlFor="pw">Nova senha</label>
        <input id="pw" type="password" autoComplete="new-password" minLength={10} className="field" value={pw} onChange={(e) => setPw(e.target.value)} required />
      </div>
      <div>
        <label className="label" htmlFor="pw2">Repita a nova senha</label>
        <input id="pw2" type="password" autoComplete="new-password" minLength={10} className="field" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
      </div>
      <button type="submit" className="btn-primary" disabled={busy}>Trocar senha</button>
      {msg && <p role="status" className={msg.ok ? "text-ok" : "font-semibold text-alert"}>{msg.text}</p>}
    </form>
  );
}
