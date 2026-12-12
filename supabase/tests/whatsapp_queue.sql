-- WhatsApp inbound queue. Run like reminder_triggers.sql; everything is rolled back.
begin;

do $$
declare
  c constant uuid := 'c0000000-0000-4000-8000-000000000001';
  got text[];
begin
  insert into whatsapp_inbound_messages (message_id, clinic_id, sender, body)
  values ('t-1', c, '5511900000001', 'oi'), ('t-2', c, '5511900000001', 'quero marcar'), ('t-3', c, '5511900000002', 'outra pessoa');

  select array_agg(m.message_id) into got from claim_whatsapp_messages(c, '5511900000001') m;
  assert got = '{t-1,t-2}', format('expected both messages of the sender in order, got %s', got);

  -- While they are being answered, a new message waits; other senders do not.
  insert into whatsapp_inbound_messages (message_id, clinic_id, sender, body) values ('t-4', c, '5511900000001', 'vacina');
  assert not exists (select 1 from claim_whatsapp_messages(c, '5511900000001')), 'two workers on the same sender';
  assert exists (select 1 from claim_whatsapp_messages(c, '5511900000002')), 'another sender was blocked';

  perform complete_whatsapp_messages(c, '{t-1,t-2}');
  assert not exists (select 1 from whatsapp_inbound_messages where message_id in ('t-1', 't-2') and (status <> 'done' or body is not null or sender is not null)),
    'handled messages must not keep personal data';
  select array_agg(m.message_id) into got from claim_whatsapp_messages(c, '5511900000001') m;
  assert got = '{t-4}', format('expected the waiting message, got %s', got);

  -- A crashed worker: the claim expires.
  update whatsapp_inbound_messages set claimed_at = now() - interval '6 minutes' where message_id = 't-4';
  assert exists (select 1 from claim_whatsapp_messages(c, '5511900000001')), 'expired claim was not released';

  assert not has_function_privilege('authenticated', 'claim_whatsapp_messages(uuid, text)', 'execute')
     and not has_function_privilege('anon', 'complete_whatsapp_messages(uuid, text[])', 'execute'), 'queue is open to users';

  raise notice 'whatsapp queue tests passed';
end $$;

rollback;
