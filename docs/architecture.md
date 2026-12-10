# Architecture overview

VetAgenda is a multi-tenant scheduling platform for veterinary clinics. A single
Next.js application serves three surfaces:

- **Public clinic page** (`/c/[slug]`): text and voice chat with the assistant.
- **Clinic dashboard** (`/painel`): calendar per vet, manual booking, configuration,
  integrations, conversation history. Authenticated with Supabase Auth.
- **Platform admin** (`/admin`): clinics and subscriptions.

All data lives in one Supabase Postgres database. Every clinic-owned table carries
`clinic_id` and is protected by Row Level Security.

## Key decisions

| Decision | Reason |
| --- | --- |
| One database, `clinic_id` on every row, RLS on every table | Cheapest model that still gives hard isolation; RLS is enforced by Postgres, not by application discipline. |
| Assistant and webhooks run server-side with the service-role key | Tutors are not Supabase Auth users. Server code scopes every query by the `clinic_id` resolved from the request (clinic slug or WhatsApp phone number id), never from LLM output. |
| Tutor identity comes from the channel | WhatsApp sender number, or an SMS one-time code on the web. The LLM cannot choose whose data it reads: tools read the verified phone from the tool context. |
| Availability engine is a pure TypeScript function | Deterministic, unit-tested, reused by the assistant, the dashboard and the reschedule flow. |
| Double booking is prevented by `EXCLUDE USING gist` constraints | Two concurrent bookings for the same vet (or room) cannot both commit, whatever the UI did. Booking goes through a `book_appointment` SQL function that also takes a per-vet advisory lock and checks Google busy blocks inside the same transaction. |
| Each room and bed is one `resources` row | Capacity becomes "count of free rows of a type", which lets the same exclusion constraint guard rooms and beds. |
| Hospitalizations are a separate table with a date range on a bed | They are multi-day bed reservations, created only by staff. The assistant has no tool that writes to it. |
| Secrets encrypted at the application layer (AES-256-GCM) | WhatsApp and Google tokens are stored as ciphertext in tables that have RLS enabled and no policies, so only the service role can read them. |

## Component and data flow

```mermaid
flowchart LR
  subgraph Clients
    T1[Tutor - web text chat]
    T2[Tutor - web voice chat]
    T3[Tutor - WhatsApp]
    S[Clinic staff - dashboard]
  end

  subgraph NextJS[Next.js App Router - server]
    CHAT[/api/chat\nassistant runtime/]
    VOICE[/api/voice\nSTT + TTS/]
    WA[/api/webhooks/whatsapp/]
    DASH[/dashboard server actions/]
    CRON[/api/cron/*\nreminders, calendar sync/]
    subgraph Core[Domain core]
      TOOLS[Assistant tools\ntyped schemas]
      BOOK[Booking service]
      ENG[Availability engine\npure function]
    end
  end

  LLM[(LLM with tool calling)]
  DB[(Supabase Postgres\nRLS + exclusion constraints)]
  GCAL[(Google Calendar API)]
  META[(WhatsApp Cloud API)]
  RES[(Resend - email)]
  TW[(Twilio - SMS / Verify)]

  T1 --> CHAT
  T2 --> VOICE --> CHAT
  T3 --> META --> WA --> CHAT
  CHAT <--> LLM
  CHAT --> TOOLS --> BOOK --> ENG
  BOOK -->|rpc book_appointment| DB
  ENG -.reads rules, busy times.-> DB
  S --> DASH --> BOOK
  DASH -->|user JWT, RLS| DB
  CRON --> DB
  CRON --> RES
  CRON --> TW
  CRON --> META
  CRON <-->|push events / read busy| GCAL
  CHAT -->|reply| META
```

## Booking sequence (assistant)

```mermaid
sequenceDiagram
  participant U as Tutor
  participant A as Assistant runtime
  participant L as LLM
  participant T as Tools
  participant E as Availability engine
  participant D as Postgres
  U->>A: "Quero vacinar o Thor amanhã de manhã"
  A->>L: messages + tool schemas
  L->>T: check_availability(service, date range)
  T->>D: rules, exceptions, appointments, busy blocks, resources
  T->>E: compute slots
  E-->>T: free slots
  T-->>L: slots
  L-->>U: "Tenho 09:00 ou 09:30. Qual prefere?"
  U->>A: "09:30"
  L->>T: create_appointment(...)
  T->>E: re-validate slot
  T->>D: rpc book_appointment (lock + exclusion constraint)
  D-->>T: appointment or 23P01 conflict
  T-->>L: result
  L-->>U: confirmation
```

## Tenant resolution

| Entry point | How `clinic_id` is resolved |
| --- | --- |
| Public page / web chat | `clinics.slug` from the URL |
| WhatsApp webhook | `metadata.phone_number_id` → `clinic_integrations.whatsapp_phone_number_id` |
| Dashboard | `clinic_members` row of the signed-in user (RLS) |
| Cron jobs | Iterate clinics; every query filtered by `clinic_id` |

## Module layout

```
src/
  lib/
    availability/   engine.ts (pure), intervals.ts, tests
    booking/        types, repository interface, Supabase + in-memory repositories, booking service
    assistant/
      tools/        JSON schemas, handlers, registry, tests
    util/           phone normalization, crypto, errors
supabase/
  migrations/       schema, RLS, booking functions
  seed.sql          demo clinic
```
