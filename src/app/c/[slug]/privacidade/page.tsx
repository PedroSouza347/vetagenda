import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { publicContext } from "@/lib/public/context";

export const metadata: Metadata = { title: "Aviso de privacidade" };

export default async function PrivacyPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { clinic } = await publicContext(slug);
  if (!clinic) notFound();

  return (
    <main className="mx-auto max-w-prose px-5 py-10">
      <p className="mb-6">
        <Link href={`/c/${clinic.slug}`}>Voltar para {clinic.name}</Link>
      </p>
      <h1 className="mb-2 text-4xl font-bold">Aviso de privacidade</h1>
      <p className="mb-8 text-ink-soft">Versão {clinic.privacyNoticeVersion}</p>

      <div className="space-y-6 [&_h2]:mb-2 [&_h2]:text-xl [&_h2]:font-bold">
        <section>
          <h2>Quem trata seus dados</h2>
          <p>
            {clinic.name} é a controladora dos dados informados no agendamento. A plataforma VetAgenda opera o sistema
            em nome da clínica.
          </p>
        </section>
        <section>
          <h2>Quais dados guardamos</h2>
          <p>
            Seu nome, celular e, se você informar, e-mail. Do seu pet: nome, espécie, raça, sexo, idade ou data de
            nascimento, peso e se é castrado. Também guardamos seus agendamentos e as mensagens trocadas com o
            assistente.
          </p>
        </section>
        <section>
          <h2>Para que usamos</h2>
          <p>
            Para marcar, remarcar e cancelar atendimentos, enviar confirmações e lembretes (inclusive de reforço de
            vacina) e manter o histórico de agendamentos da clínica. Não vendemos nem compartilhamos seus dados para
            publicidade.
          </p>
        </section>
        <section>
          <h2>Com quem compartilhamos</h2>
          <p>
            Com os serviços necessários para funcionar: hospedagem e banco de dados, envio de SMS e verificação de
            telefone (Twilio), e-mail (Resend), WhatsApp (Meta) e o provedor de inteligência artificial que processa as
            mensagens do assistente (Anthropic). Se o veterinário usa a Google Agenda, o nome do pet, o serviço, o
            primeiro nome do tutor e o motivo da consulta aparecem como compromisso na agenda dele.
          </p>
        </section>
        <section>
          <h2>Seus direitos (LGPD)</h2>
          <p>
            Você pode, a qualquer momento, baixar uma cópia dos seus dados, pedir a exclusão deles e deixar de receber
            lembretes. Para baixar ou excluir, use a página{" "}
            <Link href={`/c/${clinic.slug}/meus-dados`}>Meus dados</Link>. Para parar os lembretes, responda SAIR a
            qualquer lembrete ou peça à clínica.
          </p>
        </section>
        <section>
          <h2>Contato</h2>
          <p>
            Dúvidas sobre seus dados: {clinic.email ?? "fale com a clínica"}
            {clinic.phoneE164 ? ` ou ${clinic.phoneE164}` : ""}.
          </p>
        </section>
      </div>
    </main>
  );
}
