import Link from "next/link";

export default function Home() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col justify-center gap-6 px-6 py-16">
      <h1 className="text-5xl font-bold">VetAgenda</h1>
      <p className="text-lg text-ink-soft">
        Agenda online para clínicas veterinárias. Os tutores marcam, remarcam e cancelam consultas conversando com um
        assistente por texto, voz ou WhatsApp.
      </p>
      <div className="flex flex-wrap gap-3">
        <Link href="/c/demo" className="btn-primary no-underline">
          Ver a página da clínica demo
        </Link>
        <Link href="/painel" className="btn-quiet no-underline">
          Entrar no painel da clínica
        </Link>
      </div>
    </main>
  );
}
