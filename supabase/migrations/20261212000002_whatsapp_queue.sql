-- WhatsApp inbound queue. Messages are stored before the webhook is acknowledged
-- and taken by one worker at a time per sender, in arrival order, so messages
-- sent in a row never run overlapping assistant turns.
--
-- Text and sender are personal data: they stay only until the message is handled.
-- The row itself remains, to ignore repeated deliveries.

alter table public.whatsapp_inbound_messages
  add column seq bigint generated always as identity,
  add column sender text,
  add column body text,
  add column claimed_at timestamptz,
  -- Messages received before this migration were already answered.
  add column status text not null default 'done' check (status in ('pending', 'processing', 'done'));
alter table public.whatsapp_inbound_messages alter column status set default 'pending';

create index whatsapp_inbound_open_idx on public.whatsapp_inbound_messages (clinic_id, sender, seq)
  where status <> 'done';

-- Takes every waiting message of a sender, or nothing while another worker is
-- answering that sender. A claim expires after 5 minutes (longer than the webhook
-- may run), so messages of a crashed worker are picked up with the next message.
create or replace function public.claim_whatsapp_messages(p_clinic_id uuid, p_sender text)
returns table (message_id text, body text)
language plpgsql set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('wa:' || p_clinic_id::text || ':' || p_sender, 0));

  if exists (
    select 1 from whatsapp_inbound_messages m
    where m.clinic_id = p_clinic_id and m.sender = p_sender
      and m.status = 'processing' and m.claimed_at > now() - interval '5 minutes'
  ) then
    return;
  end if;

  return query
  with claimed as (
    update whatsapp_inbound_messages m
    set status = 'processing', claimed_at = now()
    where m.clinic_id = p_clinic_id and m.sender = p_sender and m.status <> 'done'
    returning m.message_id, m.body, m.seq
  )
  select c.message_id, c.body from claimed c order by c.seq;
end $$;

create or replace function public.complete_whatsapp_messages(p_clinic_id uuid, p_message_ids text[])
returns void
language sql set search_path = public as $$
  update whatsapp_inbound_messages
  set status = 'done', sender = null, body = null, claimed_at = null
  where clinic_id = p_clinic_id and message_id = any (p_message_ids);
$$;

revoke all on function public.claim_whatsapp_messages(uuid, text) from public, anon, authenticated;
revoke all on function public.complete_whatsapp_messages(uuid, text[]) from public, anon, authenticated;
grant execute on function public.claim_whatsapp_messages(uuid, text) to service_role;
grant execute on function public.complete_whatsapp_messages(uuid, text[]) to service_role;
