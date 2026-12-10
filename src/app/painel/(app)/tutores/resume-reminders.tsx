"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { resumeRemindersAction } from "../actions";

export function ResumeRemindersButton({ tutorId }: { tutorId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className="mt-1 text-sm text-collar underline"
      disabled={pending}
      onClick={() => {
        if (!window.confirm("O tutor pediu para voltar a receber lembretes?")) return;
        start(async () => {
          const r = await resumeRemindersAction(tutorId);
          if (r.ok) router.refresh();
          else window.alert(r.error);
        });
      }}
    >
      Voltar a enviar lembretes
    </button>
  );
}
