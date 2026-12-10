import { NextResponse } from "next/server";
import { z } from "zod";
import { currentConversation, jsonError, publicContext } from "@/lib/public/context";
import { clearTutorSession } from "@/lib/session/tutor-session";

/**
 * LGPD rights of the tutor (data export and deletion), scoped to this clinic and
 * to the phone verified in the current session.
 */
async function verifiedScope(slug: string) {
  const ctx = await publicContext(slug);
  if (!ctx.clinic) return { error: jsonError("Clínica não encontrada.", 404) } as const;
  const conversation = await currentConversation(ctx.clinic, ctx.conversations);
  if (!conversation?.verifiedPhone) return { error: jsonError("Confirme seu telefone primeiro.", 401) } as const;
  return { ...ctx, clinic: ctx.clinic, phone: conversation.verifiedPhone } as const;
}

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const scope = await verifiedScope((await params).slug);
  if ("error" in scope) return scope.error;
  const { db, clinic, phone } = scope;

  const { data: tutor } = await db
    .from("tutors")
    .select("id, name, phone_e164, email, reminders_opt_out, privacy_consent_at, privacy_consent_version, created_at")
    .eq("clinic_id", clinic.id)
    .eq("phone_e164", phone)
    .maybeSingle();

  const tutorId = tutor?.id ?? "00000000-0000-0000-0000-000000000000";
  const [pets, appointments, consents, vaccinations, conversations] = await Promise.all([
    db.from("pets").select("name, species, breed, sex, birth_date, approx_age_months, weight_kg, neutered, created_at").eq("clinic_id", clinic.id).eq("tutor_id", tutorId),
    db.from("appointments").select("starts_at, ends_at, status, source, notes, services(name), veterinarians(name), pets(name)").eq("clinic_id", clinic.id).eq("tutor_id", tutorId).order("starts_at"),
    db.from("consents").select("purpose, granted, notice_version, channel, created_at").eq("clinic_id", clinic.id).eq("tutor_id", tutorId),
    db.from("vaccinations").select("vaccine_name, applied_on, booster_due_on, pets!inner(tutor_id, name)").eq("clinic_id", clinic.id).eq("pets.tutor_id", tutorId),
    db.from("conversations").select("id, channel, started_at, conversation_messages(role, content, created_at)").eq("clinic_id", clinic.id).eq("verified_phone_e164", phone),
  ]);

  const body = {
    exported_at: new Date().toISOString(),
    clinic: clinic.name,
    tutor: tutor ? { ...tutor, id: undefined } : null,
    pets: pets.data ?? [],
    appointments: appointments.data ?? [],
    vaccinations: (vaccinations.data ?? []).map(({ pets: pet, ...v }) => ({ ...v, pet: (pet as unknown as { name: string }).name })),
    consents: consents.data ?? [],
    conversations: (conversations.data ?? []).map((c) => ({
      channel: c.channel,
      started_at: c.started_at,
      messages: (c.conversation_messages ?? []).filter((m) => m.content && m.role !== "tool"),
    })),
  };

  await db.from("data_subject_requests").insert({ clinic_id: clinic.id, phone_e164: phone, kind: "export", status: "completed", completed_at: new Date().toISOString() });

  return new NextResponse(JSON.stringify(body, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="meus-dados-${clinic.slug}.json"`,
      "Cache-Control": "no-store",
    },
  });
}

const DeleteBody = z.object({ confirm: z.literal("EXCLUIR") });

export async function DELETE(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const scope = await verifiedScope((await params).slug);
  if ("error" in scope) return scope.error;
  if (!DeleteBody.safeParse(await req.json().catch(() => null)).success) {
    return jsonError('Digite EXCLUIR para confirmar.', 400);
  }
  const { db, clinic, phone } = scope;

  // Conversations first (messages cascade), then the tutor: pets, appointments,
  // consents, vaccinations and reminders cascade from it.
  const { error: convError } = await db.from("conversations").delete().eq("clinic_id", clinic.id).eq("verified_phone_e164", phone);
  const { error: tutorError } = await db.from("tutors").delete().eq("clinic_id", clinic.id).eq("phone_e164", phone);
  if (convError || tutorError) {
    console.error("[lgpd] deletion failed", convError ?? tutorError);
    return jsonError("Não foi possível excluir agora. Tente novamente ou fale com a clínica.", 500);
  }
  await db.from("data_subject_requests").insert({ clinic_id: clinic.id, phone_e164: phone, kind: "deletion", status: "completed", completed_at: new Date().toISOString() });
  await clearTutorSession();
  return NextResponse.json({ deleted: true });
}
