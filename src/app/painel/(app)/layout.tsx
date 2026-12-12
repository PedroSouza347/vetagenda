import Link from "next/link";
import { getDashboardContext } from "@/lib/auth/dashboard";
import { signOutAction } from "./actions";
import { NavLink } from "./nav-link";

export const dynamic = "force-dynamic";

const ROLE_LABELS = { clinic_admin: "Administrador", veterinarian: "Veterinário", staff: "Recepção" } as const;

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const ctx = await getDashboardContext();
  const admin = ctx.role === "clinic_admin";
  const links = [
    { href: "/painel", label: "Agenda" },
    { href: "/painel/agendar", label: "Novo agendamento" },
    { href: "/painel/tutores", label: "Tutores e pets" },
    { href: "/painel/internacoes", label: "Internações" },
    ...(ctx.role !== "veterinarian" ? [{ href: "/painel/conversas", label: "Conversas" }] : []),
    { href: "/painel/horarios", label: "Horários" },
    ...(admin ? [{ href: "/painel/servicos", label: "Serviços" }, { href: "/painel/equipe", label: "Equipe e salas" }, { href: "/painel/integracoes", label: "Clínica e integrações" }] : []),
  ];

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[15rem_1fr]">
      <aside className="border-b border-line bg-ink text-paper md:min-h-dvh md:border-b-0">
        <div className="px-5 py-5">
          <p className="font-display text-xl font-bold leading-tight">{ctx.clinicName}</p>
          <p className="text-sm opacity-75">{ROLE_LABELS[ctx.role]}</p>
        </div>
        <nav aria-label="Painel" className="flex gap-1 overflow-x-auto px-3 pb-3 md:flex-col md:overflow-visible">
          {links.map((l) => (
            <NavLink key={l.href} href={l.href}>
              {l.label}
            </NavLink>
          ))}
        </nav>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 pb-4 text-sm md:block md:space-y-2 md:py-6">
          <Link href={`/c/${ctx.clinicSlug}`} className="block text-paper/80" target="_blank">
            Abrir página pública
          </Link>
          <Link href="/painel/conta" className="block text-paper/80">
            Minha conta
          </Link>
          <form action={signOutAction}>
            <button type="submit" className="text-paper/80 underline">
              Sair
            </button>
          </form>
        </div>
      </aside>
      <main className="min-w-0 px-4 py-6 md:px-8">{children}</main>
    </div>
  );
}
