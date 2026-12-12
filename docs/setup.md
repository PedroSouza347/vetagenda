# Setup guide

How to take VetAgenda from this repository to a running service with real
integrations. Each integration is optional except Supabase and the LLM: the app
degrades gracefully (a channel that is not configured is skipped, and the
reminder records why).

For local development only, the README's "Running locally" section is enough.

Contents:

1. [What you need](#1-what-you-need)
2. [Supabase](#2-supabase)
3. [App secrets](#3-app-secrets)
4. [Deploy on Vercel](#4-deploy-on-vercel)
5. [Scheduled jobs](#5-scheduled-jobs)
6. [Add a clinic](#6-add-a-clinic)
7. [Assistant (Anthropic)](#7-assistant-anthropic)
8. [SMS and phone verification (Twilio)](#8-sms-and-phone-verification-twilio)
9. [Email (Resend)](#9-email-resend)
10. [WhatsApp (Meta Cloud API)](#10-whatsapp-meta-cloud-api)
11. [Google Calendar](#11-google-calendar)
12. [Go-live checklist](#12-go-live-checklist)
13. [LGPD notes](#13-lgpd-notes)
14. [Troubleshooting](#14-troubleshooting)

---

## 1. What you need

| Account | Used for | Required |
| --- | --- | --- |
| [Supabase](https://supabase.com) | Postgres, Auth, RLS | yes |
| [Vercel](https://vercel.com) (or any Node.js host) | Hosting, scheduled jobs | yes |
| [Anthropic Console](https://console.anthropic.com) | The assistant | yes |
| [Twilio](https://www.twilio.com) | Phone verification on the web chat, SMS reminders | for the web chat in production |
| [Resend](https://resend.com) and a domain you control | Email reminders | optional |
| [Meta for Developers](https://developers.facebook.com) and a Meta Business portfolio | WhatsApp | optional |
| [Google Cloud](https://console.cloud.google.com) | Google Calendar sync | optional |

Tools: Node.js 20+, the [Supabase CLI](https://supabase.com/docs/guides/cli),
and Docker if you also want the local stack.

Every variable mentioned below is listed in [.env.example](../.env.example).
Variables without the `NEXT_PUBLIC_` prefix are secrets: they are read only by
server code and must never be exposed to the browser.

## 2. Supabase

1. Create a project. For Brazilian clinics pick the São Paulo region
   (`sa-east-1`): lower latency, and personal data stays in Brazil.
2. Link the repository and apply the migrations:

   ```sh
   supabase login
   supabase link --project-ref <project-ref>
   supabase db push          # applies supabase/migrations, in order
   ```

   Do **not** run `supabase/seed.sql` in production: it creates a demo clinic
   and a demo admin with a published password.
3. Authentication settings (Dashboard → Authentication):
   - Turn off public sign-ups for email. Dashboard logins are created by the
     onboarding script (section 6); nobody should be able to register.
   - Set the Site URL to your app URL (`https://agenda.example.com.br`).
4. Copy the keys (Dashboard → Project Settings → API keys):
   - Project URL → `NEXT_PUBLIC_SUPABASE_URL`
   - anon key → `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - service_role key → `SUPABASE_SERVICE_ROLE_KEY`

   The service-role key bypasses RLS. The app uses it only in server code that
   scopes every query by `clinic_id`; keep it out of anything client-side.

What the migrations set up: tenant isolation with RLS on every table,
anti-double-booking constraints, the booking functions, and the reminder
triggers. Tables holding secrets (`clinic_integrations`,
`google_calendar_connections`) have RLS on and no policies, so only the server
can read them.

## 3. App secrets

Generate each of these once per environment:

```sh
# APP_ENCRYPTION_KEY: 32 bytes, base64 (AES-256-GCM for stored tokens)
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
# SESSION_SECRET: signs chat sessions, OAuth state and opt-out links
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
# CRON_SECRET: protects the scheduled-job endpoints (16+ characters)
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

- `APP_ENCRYPTION_KEY` encrypts WhatsApp access tokens and Google tokens in the
  database. If you change it, stored tokens can no longer be read: each clinic
  must save its WhatsApp token again and each vet must reconnect Google.
- Changing `SESSION_SECRET` signs everyone out of the web chat and invalidates
  opt-out links already sent by email. Nothing else breaks.
- Leave `DEV_PHONE_VERIFICATION` unset or `false` in production (it is ignored
  there anyway).

## 4. Deploy on Vercel

1. Import the GitHub repository in Vercel. The defaults for Next.js work.
2. Add the environment variables for Production (and Preview if you use it):
   everything from sections 2, 3 and 7, plus each integration you enable.
   `NEXT_PUBLIC_APP_URL` must be the public URL with `https://` and no trailing
   slash. It is used for OAuth redirects, links in reminders and the Twilio
   signature check, so it has to match exactly what external services call.
3. Optional: run functions close to the database by adding
   `"regions": ["gru1"]` (São Paulo) to [vercel.json](../vercel.json).
4. Deploy, then open `https://<your-app>/painel/entrar` to confirm the app can
   reach Supabase (the login page loads and a wrong password shows an error).

Other hosts work too: run `npm run build && npm start` on Node.js 20+, set the
same variables, and schedule the jobs from section 5 yourself.

## 5. Scheduled jobs

| Endpoint | What it does | Suggested interval |
| --- | --- | --- |
| `GET /api/cron/reminders` | Sends due reminders by email, SMS and WhatsApp | every 10 minutes |
| `GET /api/cron/google` | Pushes appointment changes to Google and refreshes busy times | every 15 minutes |

Both require the header `Authorization: Bearer $CRON_SECRET`.
[vercel.json](../vercel.json) declares them, and Vercel Cron sends that header
automatically when `CRON_SECRET` is set in the project.

On a Vercel plan whose cron jobs cannot run that often, or on another host,
call the endpoints from any scheduler (GitHub Actions, cron-job.org, a system
crontab):

```sh
curl -fsS https://<your-app>/api/cron/reminders -H "Authorization: Bearer $CRON_SECRET"
curl -fsS https://<your-app>/api/cron/google    -H "Authorization: Bearer $CRON_SECRET"
```

Each call returns a JSON summary, for example
`{"sent":3,"skipped":1,"failed":0,"retrying":0}`. Each reminder is leased
to one run while it is sent, so overlapping runs do not pick the same one. If a
run crashes, its reminders are retried after 15 minutes; a message that went out
just before the crash can then repeat. A reminder
more than 6 hours late is skipped instead of sent out of context, so long
scheduler outages do not produce a burst of stale messages.

## 6. Add a clinic

There is no self-service sign-up in this version. Platform super admins manage
clinics at `/plataforma`: create a clinic with its first admin, set the plan and
subscription status, and suspend or reactivate it. Suspending takes the public
page, dashboard, WhatsApp and reminders offline and keeps the data.

To make yourself a super admin, create a user in Supabase (Authentication →
Users → Add user) and run in the SQL editor:

```sql
insert into public.platform_admins (user_id)
select id from auth.users where email = 'you@example.com';
```

Use an account that belongs to no clinic: signing in then opens `/plataforma`.
A clinic created there starts empty, and its admin adds vets, logins, rooms,
services and hours in the dashboard.

To create a clinic with a starter setup in one go, use the
script, from a trusted machine with the production variables in a local env
file:

```sh
node --env-file=.env.production.local scripts/create-clinic.mjs \
  --slug clinica-sao-francisco --name "Clínica São Francisco" \
  --admin-email dono@clinicasaofrancisco.com.br \
  --vet "Dra. Ana Souza|ana@clinicasaofrancisco.com.br" --vet "Dr. Bruno Lima" \
  --consult-rooms 2 --surgery --imaging --beds 4 \
  --hours "08:00-12:00,13:00-18:00" --saturday "08:00-12:00" \
  --phone "+551133334444" --address "Rua Exemplo, 100 - São Paulo/SP"
```

It creates the clinic, the admin login, one login per vet given with an email
(vets without an email appear on the agenda but cannot sign in), one row per
room and bed, a starter service catalog without prices, and the weekday hours
for every vet. Temporary passwords are printed once; each person changes theirs
under **Minha conta**. If any step fails, everything created so far is removed.

Then, signed in as the clinic admin:

1. **Serviços**: set prices, durations, buffers and which vet does what.
2. **Horários**: adjust each vet's week, add holidays and days off.
3. **Clínica e integrações**: contact details, booking rules (lead time,
   cancellation notice, reminder hours, auto-confirmation), channels.
4. Share the public page `https://<your-app>/c/<slug>`.

The clinic admin manages vets, rooms, beds and logins under **Equipe e salas**:
each new login gets a temporary password, shown once. A vet or room with future
bookings cannot be deactivated until those are moved or cancelled.

## 7. Assistant (Anthropic)

1. In the Anthropic Console, create an API key for this app.
2. Set `ANTHROPIC_API_KEY`. Optional:
   - `ASSISTANT_MODEL` (default `claude-opus-5-5`).
   - `ASSISTANT_EFFORT`: `low`, `medium` (default, good for chat) or `high`.

The assistant only changes data through its eight booking tools, and every tool
runs through the availability engine and the database constraints. Requests
use prompt caching for the fixed instructions, and a server-side fallback
answers if the main model declines a message. Without a key the chat replies
with a friendly error and the rest of the app keeps working. (In local
development it runs a scripted demo instead.)

## 8. SMS and phone verification (Twilio)

The web chat identifies the tutor by phone with a one-time SMS code (Twilio
Verify). The same account sends SMS reminders.

1. Copy the Account SID and Auth Token from the Twilio Console into
   `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN`.
2. **Verify**: Console → Verify → Services → create a service. Put its SID
   (starts with `VA`) in `TWILIO_VERIFY_SERVICE_SID`.
3. **Reminders**: get a phone number or sender that can send SMS to Brazil
   (check Twilio's guidelines for Brazil, which change over time) and put it in
   `TWILIO_FROM_NUMBER` in E.164 format.
4. **Replies (SAIR)**: on that number's Messaging configuration, set
   "A message comes in" to Webhook, `POST`,
   `https://<your-app>/api/webhooks/twilio/sms`. The app validates Twilio's
   signature against `NEXT_PUBLIC_APP_URL` + that path, so the URL in Twilio
   must be exactly that.
5. Per clinic, the admin turns SMS reminders on under **Clínica e
   integrações**.

Trial accounts only deliver to verified numbers; upgrade before going live.

## 9. Email (Resend)

1. Add your sending domain in Resend and create the DNS records it shows
   (SPF and DKIM). Wait until the domain shows as verified.
2. Create an API key with sending access → `RESEND_API_KEY`.
3. Set `EMAIL_FROM` to an address on that domain, for example
   `"Lembretes VetAgenda <lembretes@seudominio.com.br>"`.

Every reminder email carries a signed "stop reminders" link and a
`List-Unsubscribe` header pointing to `/lembretes/sair`. Email reminders are on
by default for each clinic and go only to tutors with an email address.

## 10. WhatsApp (Meta Cloud API)

One Meta app (one webhook) serves every clinic. Each clinic brings its own
WhatsApp Business Account (WABA) and phone number; the app routes messages by
phone number ID.

### 10.1 The platform's Meta app (once)

1. At developers.facebook.com create an app of type Business and add the
   WhatsApp product.
2. App settings → Basic → App secret → `WHATSAPP_APP_SECRET`. The webhook
   rejects any request whose `X-Hub-Signature-256` does not match it.
3. Choose any random string for `WHATSAPP_VERIFY_TOKEN`.
4. WhatsApp → Configuration → Webhook:
   - Callback URL: `https://<your-app>/api/webhooks/whatsapp`
   - Verify token: the value of `WHATSAPP_VERIFY_TOKEN`
   - Subscribe to the `messages` field.
5. Set `WHATSAPP_GRAPH_API_VERSION` to the Graph API version you tested with
   (default `v23.0`).

### 10.2 Each clinic

1. In the clinic's Meta Business portfolio, add and verify the clinic's phone
   number in WhatsApp Manager. Note the **Phone number ID** and the **WhatsApp
   Business Account ID**.
2. Create a permanent access token: Business settings → Users → System users →
   add a system user, assign it the app and the WABA, then generate a token with
   `whatsapp_business_messaging` and `whatsapp_business_management`.
3. If the WABA is not owned by the same business as the app, subscribe it to
   the app so its messages reach the webhook:

   ```sh
   curl -X POST "https://graph.facebook.com/v23.0/<WABA_ID>/subscribed_apps" \
     -H "Authorization: Bearer <token>"
   ```

4. Create the message templates in WhatsApp Manager → Message templates,
   category **Utility**, language **Portuguese (BR)**. Reminders start new
   conversations, which WhatsApp only allows with approved templates. The names
   and variable order must be these:

   `confirmacao_agendamento` (6 variables)

   ```text
   Olá, {{1}}! Agendamento confirmado: {{3}} de {{2}} em {{4}}, às {{5}}, na {{6}}.
   Precisa remarcar ou cancelar? É só responder esta mensagem.
   ```

   Variables: the same as `lembrete_agendamento`. Sent when an appointment is
   confirmed or moved, unless the clinic turns it off. Not sent on WhatsApp for
   bookings made in the WhatsApp chat, where the assistant already confirmed.

   `lembrete_agendamento` (6 variables)

   ```text
   Olá, {{1}}! Lembrete: {{2}} tem {{3}} na {{6}} em {{4}}, às {{5}}.
   Precisa remarcar ou cancelar? É só responder esta mensagem.
   ```

   Variables: tutor's first name, pet, service, day (e.g. "terça-feira,
   15/12/2026"), time, clinic name.

   `lembrete_reforco_vacina` (5 variables)

   ```text
   Olá, {{1}}! O reforço da vacina {{3}} de {{2}} vence em {{4}}.
   Responda esta mensagem para agendar com a {{5}}.
   ```

   Variables: tutor's first name, pet, vaccine, due date, clinic name.

   The text may differ as long as the number and order of variables match.
5. In the dashboard, under **Clínica e integrações → WhatsApp**, the clinic
   admin enters the phone number ID, the WABA ID, the display number and the
   token, and turns on "Atender pelo WhatsApp". The token is encrypted before it
   is stored and is never sent back to the browser.

How it behaves:

- A tutor who writes to the clinic is answered by the same assistant as the web
  chat. Their WhatsApp number is their identity, so no SMS code is needed. A
  conversation continues while messages keep coming within 12 hours.
- Writing to the clinic counts as opting in to WhatsApp reminders; "SAIR",
  "PARAR" or "STOP" turns all reminders off for that clinic.
- Only text is understood. Audio and media get a short "please type" reply.
- Meta retries deliveries; each message ID is processed once.

## 11. Google Calendar

Each vet connects their own Google account. Appointments appear in their
calendar as private events, and their other events block those times for
booking.

1. In Google Cloud, create a project and enable the **Google Calendar API**.
2. Configure the OAuth consent screen (Google Auth Platform): user type
   External, app name, support email, your domain under authorized domains, and
   the scopes `openid`, `email` and
   `https://www.googleapis.com/auth/calendar.events`.
3. Create credentials → OAuth client ID → Web application, with the authorized
   redirect URI `https://<your-app>/api/integrations/google/callback`. Copy:
   - Client ID → `GOOGLE_CLIENT_ID`
   - Client secret → `GOOGLE_CLIENT_SECRET`
   - the same redirect URI → `GOOGLE_REDIRECT_URI`
4. Publishing status. `calendar.events` is a sensitive scope:
   - While the app is in **Testing**, only the test users you list can connect,
     and Google expires their authorization after 7 days. The vet then sees
     "acesso revogado" and has to reconnect.
   - For real use, publish the app and complete Google's verification for
     sensitive scopes (privacy policy URL, scope justification, demo video).
5. A vet connects under **Horários → Minha Google Agenda**; the clinic admin
   can connect any vet under **Clínica e integrações**.

How it behaves:

- After a booking, reschedule or cancellation the change is pushed right away;
  the 15-minute job catches anything missed and refreshes busy times for the
  booking horizon (up to 120 days).
- Events created by VetAgenda are recognized and never count as busy, so
  rescheduling an appointment is never blocked by its own event. Free
  ("transparent") and declined events are ignored; all-day events block the
  whole day.
- If a vet revokes access in their Google account, the next sync marks the
  connection as revoked, removes its busy times (they are no longer reliable)
  and the dashboard asks for a reconnect.

## 12. Go-live checklist

- [ ] Migrations applied with `supabase db push`; the demo seed was **not** run.
- [ ] Email sign-ups disabled in Supabase Auth.
- [ ] `NEXT_PUBLIC_APP_URL` is the final `https://` URL with no trailing slash.
- [ ] `APP_ENCRYPTION_KEY`, `SESSION_SECRET`, `CRON_SECRET` generated for this
      environment and stored only in the host's secret settings.
- [ ] Both scheduled jobs run: call them once with `curl` and check the JSON.
- [ ] Web chat: confirm a real phone with the SMS code and book a test
      appointment; it shows on the agenda.
- [ ] Reminders: book an appointment about 2h15 ahead for a tutor with your
      email and phone; the 2h reminder arrives after the next job run.
- [ ] WhatsApp: message the clinic number, book through the chat, then send
      "SAIR" and check that "Não recebe lembretes" shows on the tutor's card.
- [ ] Google: connect a vet, create a busy event in their calendar, and check
      that the time disappears from the available slots.
- [ ] Each clinic reviewed its public page, prices and hours.

## 13. LGPD notes

- Roles: each clinic is the controller of its tutors' data; the platform
  operator processes it on the clinic's behalf. Keep a data processing
  agreement with each clinic, and with the providers you enable (Supabase,
  Vercel, Anthropic, Twilio, Resend, Meta, Google).
- The privacy notice at `/c/<slug>/privacidade` names these providers. Review
  it with each clinic and change it if you use different ones.
- Consent: tutors accept the privacy notice before phone verification on the
  web, and before registration on WhatsApp. The time and notice version are
  stored on the tutor.
- Rights: tutors download or delete their data at `/c/<slug>/meus-dados`
  (after confirming their phone); requests are logged in
  `data_subject_requests`. They stop reminders with SAIR or the email link.
- Retention is not automated in this version: decide with each clinic how long
  to keep conversation transcripts and delete older ones periodically.

## 14. Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| Chat answers "Tive um problema técnico" | `ANTHROPIC_API_KEY` missing or invalid; see the server logs |
| SMS code never arrives | Wrong `TWILIO_VERIFY_SERVICE_SID`, or a trial account sending to an unverified number |
| Twilio webhook returns 401 | `NEXT_PUBLIC_APP_URL` differs from the URL configured in Twilio (scheme, domain, trailing slash) |
| Meta says the callback URL could not be verified | `WHATSAPP_VERIFY_TOKEN` differs from what was typed in Meta, or the app is not deployed yet |
| WhatsApp messages arrive but nobody answers | The phone number ID saved in the dashboard does not match, "Atender pelo WhatsApp" is off, or the token expired; look for `whatsapp message failed` in the logs |
| WhatsApp reminders marked failed with a template error | Template not approved, wrong name or language, or a different number of variables |
| Reminders marked skipped | The reason is in `reminders.last_error` (opt-out, channel off, no email, appointment cancelled) |
| Google connect shows "não configurado" | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` or `GOOGLE_REDIRECT_URI` missing |
| Google redirect_uri_mismatch | `GOOGLE_REDIRECT_URI` differs from the URI registered on the OAuth client |
| Vet's Google connection keeps getting revoked after a week | The OAuth app is still in Testing (section 11, step 4) |
| Saved WhatsApp/Google credentials stop working everywhere | `APP_ENCRYPTION_KEY` changed (section 3) |
| Cron endpoints return 401 | Missing or wrong `Authorization: Bearer` header, or `CRON_SECRET` shorter than 16 characters |
