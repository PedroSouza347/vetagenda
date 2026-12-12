-- New enum values cannot be used in the transaction that adds them, so this is its own migration.
alter type public.reminder_kind add value if not exists 'appointment_confirmation';
