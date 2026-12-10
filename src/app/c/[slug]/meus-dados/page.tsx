import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { publicContext } from "@/lib/public/context";
import { MyData } from "./my-data";

export const metadata: Metadata = { title: "Meus dados" };

export default async function MyDataPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { clinic } = await publicContext(slug);
  if (!clinic) notFound();
  return (
    <main className="mx-auto max-w-prose px-5 py-10">
      <p className="mb-6">
        <Link href={`/c/${clinic.slug}`}>Voltar para {clinic.name}</Link>
      </p>
      <h1 className="mb-3 text-4xl font-bold">Meus dados</h1>
      <p className="mb-8">
        Baixe uma cópia ou exclua os dados que a {clinic.name} guarda sobre você e seus pets. Para isso, confirme seu
        celular.
      </p>
      <MyData slug={clinic.slug} />
    </main>
  );
}
