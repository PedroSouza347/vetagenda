import { getDashboardContext } from "@/lib/auth/dashboard";
import { PasswordForm } from "./password-form";

const ROLE: Record<string, string> = { clinic_admin: "Administrador", veterinarian: "Veterinário", staff: "Equipe" };

export default async function AccountPage() {
  const ctx = await getDashboardContext();
  return (
    <div className="max-w-md space-y-6">
      <h1 className="text-3xl font-bold">Minha conta</h1>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="font-semibold">E-mail</dt>
        <dd>{ctx.email}</dd>
        <dt className="font-semibold">Clínica</dt>
        <dd>{ctx.clinicName}</dd>
        <dt className="font-semibold">Perfil</dt>
        <dd>{ROLE[ctx.role]}</dd>
      </dl>
      <PasswordForm />
    </div>
  );
}
