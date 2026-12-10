-- Assistant conversation state.
--   raw: the exact content blocks sent to / received from the model (text,
--        tool_use, tool_result, thinking). Replayed unchanged on every turn so
--        the history stays append-only.
--   privacy_consent_at: when the tutor accepted the privacy notice in this
--        conversation (web form or explicit reply on WhatsApp).
alter table public.conversation_messages add column raw jsonb;
alter table public.conversations add column privacy_consent_at timestamptz;

-- Hospitalizations: any member may update (admit, discharge, cancel); only the
-- insert must record the creating user. The previous single policy applied the
-- created_by check to updates too, blocking other team members.
drop policy hospitalizations_write on public.hospitalizations;
create policy hospitalizations_insert on public.hospitalizations
  for insert to authenticated
  with check (public.is_clinic_member(clinic_id) and created_by = auth.uid());
create policy hospitalizations_update on public.hospitalizations
  for update to authenticated
  using (public.is_clinic_member(clinic_id))
  with check (public.is_clinic_member(clinic_id));
create policy hospitalizations_delete on public.hospitalizations
  for delete to authenticated
  using (public.has_clinic_role(clinic_id, '{clinic_admin}'));
