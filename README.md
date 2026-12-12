# VetAgenda

Multi-tenant scheduling platform for veterinary clinics in Brazil. Pet owners
(tutores) book, reschedule and cancel appointments through an AI assistant on
the clinic's public page (text and voice) and on WhatsApp.

Stack: Next.js (App Router) + TypeScript, Supabase (Postgres, Auth, RLS),
an LLM with tool calling, Resend (email), Twilio (SMS).

## Status

| Step | Content | State |
| --- | --- | --- |
| 1 | Architecture overview — [docs/architecture.md](docs/architecture.md) | done |
| 2 | Database schema, RLS, anti-double-booking — [supabase/migrations](supabase/migrations), [seed](supabase/seed.sql) | done |
| 3 | Availability engine + tests — [src/lib/availability](src/lib/availability) | done |
| 4 | Assistant tools with JSON schemas + tests — [src/lib/assistant/tools](src/lib/assistant/tools), [src/lib/booking](src/lib/booking) | done |
| 5 | Frontend: public page with text/voice chat, phone verification, LGPD pages, clinic dashboard (agenda with drag-to-reschedule, manual booking, tutors, services, hours, hospitalizations, settings, conversations) — [src/app](src/app), assistant runtime in [src/lib/assistant](src/lib/assistant) | done |
| 6 | Integrations: WhatsApp webhook, Google Calendar two-way sync, reminders by email/SMS/WhatsApp with opt-out — [src/lib/whatsapp](src/lib/whatsapp), [src/lib/google](src/lib/google), [src/lib/reminders](src/lib/reminders), [migration 5](supabase/migrations/20261210000005_integrations.sql) | done |
| 7 | Setup guide for production and every integration — [docs/setup.md](docs/setup.md); clinic onboarding script — [scripts/create-clinic.mjs](scripts/create-clinic.mjs) | done |

To deploy and connect the integrations, follow [docs/setup.md](docs/setup.md).

## How double booking is prevented

1. The availability engine (`computeAvailability`) only offers slots that respect
   working hours, exceptions, service duration plus buffers, room capacity,
   existing appointments and external calendar busy blocks.
2. `create_appointment` re-runs the engine for the requested start time.
3. The insert goes through the `book_appointment` SQL function, which takes a
   per-vet advisory lock, checks external busy blocks and block exceptions, and
   picks a free room.
4. `EXCLUDE USING gist` constraints on `appointments` (vet and room) and
   `hospitalizations` (bed) reject any overlap that still gets through, including
   direct inserts. The error (`23P01`) is mapped to `slot_taken`.

## Running locally

Requirements: Node.js 20+, Docker, [Supabase CLI](https://supabase.com/docs/guides/cli).

```sh
npm install
cp .env.example .env.local        # fill in the values (see comments in the file)
supabase start                    # local stack on ports 553xx (supabase/config.jsonc); applies migrations and seed.sql
                                  # copy the printed anon and service-role keys into .env.local
npm test                          # unit tests: availability engine, booking tools, assistant runtime, integrations
npm run typecheck
npm run dev                       # http://localhost:3000/c/demo (public page), /painel (dashboard)
```

With `DEV_PHONE_VERIFICATION=true` (ignored in production) the phone check on
the public page accepts the code `123456`, so you can test without Twilio. Without
`ANTHROPIC_API_KEY`, the chat runs a scripted demo in development: prices, free
times, booking and listing are real, through the same tools as the AI. Try it
with the example tutor, phone `(11) 98888-7777`. In production there is no demo;
without a key the chat answers with a friendly error.

Staff bookings and reschedules from the dashboard go through the same
availability engine as the assistant; staff only skip the minimum lead time and
the booking horizon.

Demo data: clinic slug `demo`, admin login `admin@demo.vet` / `demo-admin-123`,
platform super admin `plataforma@demo.vet` / `demo-plataforma-123` (opens `/plataforma`)
(local only), two vets, nine services, rooms and four hospital beds.

## Integrations

| Endpoint | Purpose |
| --- | --- |
| `GET/POST /api/webhooks/whatsapp` | Meta webhook: verify-token handshake, `X-Hub-Signature-256` check, one assistant conversation per sender (12h idle window), `SAIR` opt-out, idempotent by message id |
| `POST /api/webhooks/twilio/sms` | Inbound SMS (signature-checked): `SAIR` opts the number out of reminders |
| `GET /api/integrations/google/start?vet=` · `/callback` | Per-vet Google OAuth (signed state bound to a cookie nonce, offline access); tokens stored encrypted |
| `GET /api/cron/reminders` | Sends due reminders (leases each row to one run; retries transient failures up to 3 times) |
| `GET /api/cron/google` | Pushes changed appointments to each vet's calendar and refreshes busy blocks from it; marks revoked access |
| `/lembretes/sair?t=` | Signed opt-out page linked from reminder emails (POST to confirm) |

Cron endpoints require `Authorization: Bearer $CRON_SECRET`; [vercel.json](vercel.json)
schedules them on Vercel. Reminders are created by database triggers (a
confirmation when an appointment is confirmed or moved, 24h and 2h
before by default, configurable per clinic; vaccine boosters 7 days before the due
date), so every write path schedules them the same way.

## Database tests

```sh
docker exec -i supabase_db_<project> psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/tenant_isolation.sql
docker exec -i supabase_db_<project> psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/reminder_triggers.sql
```

[tenant_isolation.sql](supabase/tests/tenant_isolation.sql) acts as signed-in
users of two clinics calling the Supabase API directly. It tries to read and
change every table across clinics, checks the limits of each role, and fails
when a new table has no RLS or no test data. Both scripts roll back what they do.

[GitHub Actions](.github/workflows/ci.yml) runs them on every push and pull
request, with the type check, the unit tests and the build.

## Environment variables

All variables are documented in [.env.example](.env.example). Secrets never use
the `NEXT_PUBLIC_` prefix and are read only by server code. Tokens stored in the
database (WhatsApp, Google) are encrypted with `APP_ENCRYPTION_KEY`
(AES-256-GCM, [src/lib/util/crypto.ts](src/lib/util/crypto.ts)).

## Assistant tools

Defined with zod in [schemas.ts](src/lib/assistant/tools/schemas.ts); the JSON
Schema sent to the model is generated from the same definitions
(`toolDefinitions()`). All calls go through `executeTool(name, input, ctx)`:

| Tool | Purpose |
| --- | --- |
| `get_clinic_info` | Clinic data and services (duration, BRL price, preparation) |
| `find_tutor_by_phone` | Tutor and pets for the verified phone |
| `register_tutor_and_pet` | New tutor (requires privacy consent) and/or new pet |
| `check_availability` | Free slots; for surgery, requires a cleared pet or suggests a pre-surgical consultation |
| `create_appointment` | Books a slot returned by `check_availability` |
| `reschedule_appointment` | Moves one of the tutor's appointments |
| `cancel_appointment` | Cancels one of the tutor's appointments |
| `list_tutor_appointments` | Upcoming (or all) appointments of the tutor |

The tutor is never a tool argument. The tool context carries the phone verified
by the channel (WhatsApp sender, or SMS code on the web), and every handler
resolves the tutor from it. Hospitalizations have no tool: staff create them in
the dashboard.

## Scope of this version

Not included: payments, medical records (prontuário), prescriptions.
