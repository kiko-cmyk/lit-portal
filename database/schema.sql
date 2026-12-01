-- LIT Portal — Supabase Schema (MVP)
-- 2026-04-27
--
-- Run this in Supabase SQL Editor on a fresh project.
-- Excludes Collection + event_checkins (Phase 2).
-- See ../BACKEND_CONTRACT.md § 2 for the full reference.

-- ============================================================
-- 0. Extensions
-- ============================================================

create extension if not exists "uuid-ossp";
create extension if not exists "pgcrypto";

-- ============================================================
-- 1. Subscriptions + state
-- ============================================================

-- Cache is one row per (customer, subscription): a customer can hold several
-- Seal subscriptions. seal_subscription_id keeps its own UNIQUE (each Seal sub
-- is one row). Writers upsert with onConflict (customer_id, seal_subscription_id).
create table if not exists subscriptions (
  customer_id            text not null,
  seal_subscription_id   text unique not null,
  -- 1..8 desde el 1-dic-2026 (MAX_BOXES en src/lib/mix.ts; antes 1..6). En una base que ya
  -- existe este `create table` no hace nada: lo ensancha
  -- database/migrations/2026-12-01_box_count_8.sql, ANTES de desplegar el código.
  box_count              int  not null check (box_count between 1 and 8),
  frequency              text not null check (frequency in ('15d','1mo','45d','2mo','3mo','4mo','5mo','6mo')),
  flavor                 text not null,
  next_ship_date         timestamptz,
  next_box_number        int,
  status                 text not null default 'active'
                              check (status in ('active','paused','post_cancel','reactivating','expired')),
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  -- Flavor mix (2026-07-27). A sub can hold one recurring Seal line PER FLAVOR.
  -- Cache only: the composition is derived from Seal's own items, so Seal stays the
  -- single source of truth. See migrations/2026-07-27_subscriptions_mix.sql.
  composition            jsonb,
  shape                  text not null default 'packed' check (shape in ('packed','split')),
  line_count             int  not null default 1 check (line_count between 1 and 12),
  charge_total_cents     int,
  primary key (customer_id, seal_subscription_id)
);

-- `create table if not exists` above does NOT add columns to an existing database,
-- and `npm run migrate` only runs this file — so the mix columns need an explicit
-- ALTER too (same pattern as drops_events.dedup_key below).
alter table subscriptions add column if not exists composition jsonb;
alter table subscriptions add column if not exists shape text not null default 'packed';
alter table subscriptions add column if not exists line_count int not null default 1;
alter table subscriptions add column if not exists charge_total_cents int;
-- INTENCIÓN, no observación: lo que este contrato tiene derecho a pagar cuando se le
-- conservó el precio de la escalera vieja al cambiar de sabor. NULL = paga catálogo.
-- Ver database/migrations/2026-09-03_preserved_charge.sql.
alter table subscriptions add column if not exists preserved_charge_cents int
  check (preserved_charge_cents is null or preserved_charge_cents > 0);
-- Las cajas a las que corresponde ese importe: el importe preservado solo vale si las
-- cajas vivas coinciden. Sin esto, un preservado de 3 cajas sobre una sub que hoy tiene
-- 4 hace que el cron le "cure" el precio a la baja y regale 17,13 por entrega.
-- 1..8 desde el 1-dic-2026 (antes 1..6): si la columna ya existe, este `add column if not
-- exists` se salta entero, CHECK incluido; lo ensancha 2026-12-01_box_count_8.sql.
alter table subscriptions add column if not exists preserved_box_count int
  check (preserved_box_count is null or preserved_box_count between 1 and 8);

create index if not exists idx_subscriptions_status on subscriptions(status);
create index if not exists idx_subscriptions_next_ship on subscriptions(next_ship_date);
create index if not exists idx_subscriptions_split on subscriptions (shape) where shape = 'split';

-- Re-anchor intents: preserve the next-ship date across a plan change (Seal
-- regenerates the whole schedule anchored on "today"; the cron drain finishes
-- the skip when the in-request poll budget runs out — see
-- migrations/2026-06-12_subscription_reanchor_intents.sql for the full story).
-- Composite PK since the 2026-07-06 multi-sub flip: one live intent per
-- (customer, sub). This block was MISSING from schema.sql until the 2026-07-06
-- audit — a rebuilt environment came up without the table entirely.
create table if not exists subscription_reanchor_intents (
  customer_id           text not null,
  seal_subscription_id  text not null,
  preserve_date         date not null,               -- YYYY-MM-DD the next charge must hold
  exact                 boolean not null default false, -- true = land EXACTLY on it, also pulling back
                                                       -- («Tu plan», 2026-11-10); false = floor
  status                text not null default 'pending'
                          check (status in ('pending', 'done', 'failed')),
  attempts              int  not null default 0,      -- drain attempts (hard backstop)
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  primary key (customer_id, seal_subscription_id)
);

create index if not exists idx_reanchor_pending
  on subscription_reanchor_intents (status)
  where status = 'pending';

alter table subscription_reanchor_intents enable row level security;

-- Line repairs: when /api/subscription/plan cannot converge a subscription's lines
-- in-request (a failed remove_items that also couldn't be rolled back), it records
-- the desired end state here and /api/cron/mix-repair-drain reconciles it. Without
-- this, that failure leaves BOTH the old and the new line live and the next charge is
-- too HIGH — which is exactly what overcharged 7 subs in June-July 2026. See
-- migrations/2026-07-28_subscription_line_repairs.sql.
create table if not exists subscription_line_repairs (
  customer_id           text not null,
  seal_subscription_id  text not null,
  desired               jsonb not null,               -- TargetLine[] the sub must end up with
  snapshot              jsonb not null,               -- pre-mutation lines, for manual restore
  status                text not null default 'pending'
                          check (status in ('pending', 'done', 'failed')),
  attempts              int  not null default 0,
  last_error            text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  primary key (customer_id, seal_subscription_id)
);

create index if not exists idx_line_repairs_pending
  on subscription_line_repairs (updated_at)
  where status = 'pending';

alter table subscription_line_repairs enable row level security;

create table if not exists subscription_changes (
  id            uuid primary key default uuid_generate_v4(),
  -- No FK: subscriptions now has a composite PK, so a single-column FK to
  -- customer_id isn't valid. App-managed integrity (audit table, no hard deletes).
  customer_id   text not null,
  change_type   text not null check (change_type in ('plan','flavor','address','skip','skip_undo','extras','mix')),
  payload       jsonb not null,
  applied_at    timestamptz not null default now(),
  applies_from  date
);

-- El rollback de la mezcla y soporte buscan por suscripción, que vive en el payload.
create index if not exists idx_subscription_changes_seal_sub
  on subscription_changes ((payload->>'sealSubscriptionId'));
create index if not exists idx_subscription_changes_type_time
  on subscription_changes (change_type, applied_at desc);

create index if not exists idx_subscription_changes_customer on subscription_changes(customer_id, applied_at desc);

create table if not exists subscription_states (
  -- Customer-level state (keeps PK customer_id). No FK: subscriptions is now a
  -- composite PK, so a single-column FK isn't valid.
  customer_id        text primary key,
  skip_state         jsonb,
  locked_until       timestamptz,
  post_cancel_state  jsonb,
  updated_at         timestamptz not null default now()
);

-- ============================================================
-- 2. Drops + rewards
-- ============================================================

create table if not exists drops_events (
  id           uuid primary key default uuid_generate_v4(),
  customer_id  text not null,
  -- OJO: este CHECK es inline, así que en una base que YA existe editarlo aquí
  -- no hace nada. Ampliar el conjunto exige además el drop+add explícito de
  -- database/migrations/2026-09-02_profile_survey.sql, pegado a mano en el SQL
  -- Editor. Esto de aquí solo sirve para que un run limpio dé el estado final.
  action       text not null check (action in (
                  'box_shipped','referral_converted','monthly_streak',
                  'product_review','social_share','whatsapp_optin',
                  'event_checkin','reward_claim','cancel_reset','manual_adjustment',
                  'profile_survey'
                )),
  amount       int  not null,
  metadata     jsonb,
  created_at   timestamptz not null default now()
);

create index if not exists idx_drops_events_customer on drops_events(customer_id, created_at desc);
create index if not exists idx_drops_events_action on drops_events(action, created_at desc);

-- Idempotency key for REPLAYABLE awards (e.g. box_shipped re-fired by a webhook
-- retry). awardDrops() upserts ON CONFLICT (dedup_key) DO NOTHING when a key is
-- given, so a replay is a no-op instead of a duplicate award. NULLs are allowed
-- and distinct, so awards that don't opt in are never deduped.
alter table drops_events add column if not exists dedup_key text;
create unique index if not exists uq_drops_events_dedup_key on drops_events(dedup_key);

create table if not exists drops_balances (
  customer_id      text primary key,
  balance          int not null default 0,
  lifetime_earned  int not null default 0,
  tier_earned_at   timestamptz,
  streak_months    int not null default 0,
  updated_at       timestamptz not null default now()
);

-- Trigger: recompute drops_balances when drops_events changes
create or replace function recompute_drops_balance() returns trigger as $$
declare
  v_customer text := coalesce(new.customer_id, old.customer_id);
  v_balance int;
  v_lifetime int;
  v_tier_earned_at timestamptz;
begin
  select coalesce(sum(amount), 0),
         coalesce(sum(case when amount > 0 then amount else 0 end), 0)
    into v_balance, v_lifetime
    from drops_events
   where customer_id = v_customer;

  -- Tier earned at first time lifetime crosses 300 — write once, never clear
  select tier_earned_at into v_tier_earned_at
    from drops_balances where customer_id = v_customer;

  if v_tier_earned_at is null and v_lifetime >= 300 then
    -- find the timestamp at which lifetime crossed 300
    select created_at into v_tier_earned_at
      from (
        select created_at,
               sum(case when amount > 0 then amount else 0 end)
                 over (order by created_at) as running_lifetime
          from drops_events
         where customer_id = v_customer
      ) t
     where running_lifetime >= 300
     order by created_at asc
     limit 1;
  end if;

  insert into drops_balances (customer_id, balance, lifetime_earned, tier_earned_at, updated_at)
  values (v_customer, v_balance, v_lifetime, v_tier_earned_at, now())
  on conflict (customer_id) do update
     set balance         = excluded.balance,
         lifetime_earned = excluded.lifetime_earned,
         tier_earned_at  = coalesce(drops_balances.tier_earned_at, excluded.tier_earned_at),
         updated_at      = now();

  return null;
end;
$$ language plpgsql;

drop trigger if exists trg_drops_events_recompute on drops_events;
create trigger trg_drops_events_recompute
  after insert or update or delete on drops_events
  for each row execute function recompute_drops_balance();

create table if not exists claimed_rewards (
  id                     uuid primary key default uuid_generate_v4(),
  customer_id            text not null,
  reward_id              text not null,           -- e.g. 'bottle_500', 'merch_1000', 'event_2500'
  threshold              int  not null,
  merch_option           text,                    -- only for merch_1000: 'socks'|'tee'|'hoodie'
  fulfillment_method     text not null check (fulfillment_method in ('next_shipment','seat_reserved')),
  fulfillment_status     text not null default 'pending'
                              -- 'confirmed' = Seal side-effect succeeded; 'failed_rollback' =
                              -- side-effect failed AFTER the drops deduction (drops get refunded).
                              -- Must match the values rewards/claim writes.
                              check (fulfillment_status in ('pending','confirmed','failed_rollback')),
  fulfillment_metadata   jsonb,
  claimed_at             timestamptz not null default now()
);

create index if not exists idx_claimed_rewards_customer on claimed_rewards(customer_id, claimed_at desc);
-- Idempotency: the claim route relies on this unique index to turn a double-claim
-- race into a 23505 (→ 409 already_claimed). Without it two rapid clicks both
-- insert and double-fulfill (and double-deduct drops).
create unique index if not exists uq_claimed_rewards_customer_reward on claimed_rewards(customer_id, reward_id);

-- Referidos, fase 0 (2026-10-10): las columnas de estado y `referral_rewards`
-- llegan con database/migrations/2026-10-10_referrals_fase0.sql. Se reflejan
-- aquí para que una base nueva nazca igual que producción.
create table if not exists referral_codes (
  customer_id         text primary key,
  code                text not null unique check (code = upper(code)),
  status              text not null default 'pending'
                        check (status in ('pending','active','failed','disabled','retired')),
  shopify_discount_id text,
  bulk_creation_id    text,
  activated_at        timestamptz,
  disabled_at         timestamptz,
  disabled_reason     text,
  attempts            int  not null default 0,
  last_error          text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index if not exists idx_referral_codes_pending on referral_codes (updated_at) where status = 'pending';

create table if not exists referral_conversions (
  id                    uuid primary key default uuid_generate_v4(),
  referrer_customer_id  text not null,
  converted_order_id    text not null unique,
  converted_at          timestamptz not null default now(),
  drops_awarded         int  not null default 0,
  code                  text,
  friend_customer_id    text,
  friend_order_name     text,
  purchase_type         text,
  status                text not null default 'pending'
                          check (status in ('pending','qualified','rejected','review','revoked','legacy')),
  reason                text,
  signals               jsonb,
  attempts              int  not null default 0,
  last_error            text,
  qualified_at          timestamptz,
  revoked_at            timestamptz,
  friend_sub_checked_at timestamptz,
  updated_at            timestamptz not null default now()
);

create index if not exists idx_referral_conversions_referrer on referral_conversions(referrer_customer_id, converted_at desc);
create unique index if not exists uq_referral_conversions_friend_once on referral_conversions (friend_customer_id) where status = 'qualified';
create index if not exists idx_referral_conversions_open on referral_conversions (status, converted_at) where status in ('pending','review');

create table if not exists referral_rewards (
  id                          uuid primary key default uuid_generate_v4(),
  conversion_id               uuid not null unique references referral_conversions (id),
  referrer_customer_id        text not null,
  amount_cents                int  not null default 1000 check (amount_cents > 0),
  status                      text not null default 'queued'
                                check (status in ('queued','applying','applied','consumed','revoked','expired','failed')),
  status_reason               text,
  seal_subscription_id        text,
  reward_code                 text unique check (reward_code = upper(reward_code)),
  shopify_discount_id         text,
  seal_discount_ids           text[] not null default '{}',
  charge_due_at               timestamptz,
  apply_sent_at               timestamptz,
  applied_at                  timestamptz,
  consumed_at                 timestamptz,
  consumed_order_id           text unique,
  next_check_at               timestamptz default now(),
  revoked_at                  timestamptz,
  expires_at                  timestamptz not null default (now() + interval '180 days'),
  attempts                    int  not null default 0,
  last_error                  text,
  shopify_discount_deleted_at timestamptz,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now(),
  constraint referral_rewards_live_has_sub
    check (status not in ('applying','applied') or seal_subscription_id is not null),
  constraint referral_rewards_consumed_shape
    check (status <> 'consumed' or consumed_at is not null)
);

-- Como mucho UNA recompensa viva por suscripción: apply de Seal no es idempotente.
create unique index if not exists uq_referral_rewards_live_per_sub on referral_rewards (seal_subscription_id) where status in ('applying','applied');
create index if not exists idx_referral_rewards_open on referral_rewards (status, created_at) where status in ('queued','applying','applied');
create index if not exists idx_referral_rewards_referrer on referral_rewards (referrer_customer_id, created_at desc);
create index if not exists idx_referral_rewards_next_check on referral_rewards (next_check_at) where status = 'queued';

-- ============================================================
-- 3. The World (events / moments / stories)
-- ============================================================

create table if not exists events (
  id              uuid primary key default uuid_generate_v4(),
  city            text not null check (city in ('madrid','barcelona')),
  title_en        text not null,
  title_es        text not null,
  description_en  text,
  description_es  text,
  datetime        timestamptz not null,
  hero_image      text,
  ticket_url      text,
  capacity        int,
  status          text not null default 'active' check (status in ('active','past','draft')),
  created_at      timestamptz not null default now()
);

create index if not exists idx_events_city_datetime on events(city, datetime);

create table if not exists event_bookmarks (
  customer_id  text not null,
  event_id     uuid not null references events(id) on delete cascade,
  saved_at     timestamptz not null default now(),
  primary key (customer_id, event_id)
);

create table if not exists event_reservations (
  id               uuid primary key default uuid_generate_v4(),
  customer_id      text not null,
  event_id         uuid not null references events(id) on delete cascade,
  reserved_at      timestamptz not null default now(),
  reward_claim_id  uuid references claimed_rewards(id)
);

create table if not exists moments (
  id            uuid primary key default uuid_generate_v4(),
  image_url     text not null,
  caption_en    text,
  caption_es    text,
  position      int not null default 0,
  published_at  timestamptz not null default now()
);

create index if not exists idx_moments_position on moments(position, published_at desc);

create table if not exists stories (
  id            uuid primary key default uuid_generate_v4(),
  type          text not null check (type in ('feature','letter','recap')),
  slug          text not null unique,
  title_en      text not null,
  title_es      text not null,
  body_en       text,
  body_es       text,
  cover_image   text,
  published_at  timestamptz not null default now()
);

create index if not exists idx_stories_published on stories(published_at desc);

create table if not exists barcelona_waitlist (
  email      text primary key,
  joined_at  timestamptz not null default now(),
  position   serial
);

-- ============================================================
-- 4. Lifecycle / preferences
-- ============================================================

create table if not exists customer_preferences (
  customer_id            text primary key,
  language               text not null default 'en' check (language in ('en','es')),
  whatsapp_opt_in        boolean not null default false,
  first_login_completed  boolean not null default false,
  cancel_count           int not null default 0,
  last_cancelled_at      timestamptz,
  updated_at             timestamptz not null default now()
);

create table if not exists cancellations (
  id                          uuid primary key default uuid_generate_v4(),
  customer_id                 text not null,
  -- Multi-sub (2026-07-06): which sub this cancellation targets. Null on
  -- legacy rows / payloads without an id (pre-multi-sub behaviour).
  seal_subscription_id        text,
  -- scheduled/withdrawn: baja aplazada de la permanencia de 2 entregas (2026-11-30). La permanencia se
  -- canceló el mismo 30-nov y su código se deshizo: estados sin uso, se quedan porque la migración ya está aplicada.
  status                      text not null default 'pending' check (status in ('pending','committing','confirmed','scheduled','withdrawn')),
  primary_reason              text check (primary_reason in (
                                  'too_expensive','too_much_product','not_using_enough','taking_a_break','dont_like','other'
                                )),
  free_text                   text,
  step_completed              int not null default 1 check (step_completed between 1 and 4),
  started_at                  timestamptz not null default now(),
  confirmed_at                timestamptz,
  effective_last_ship_date    date,
  drops_held_at_cancel        int,
  drops_release_at            timestamptz, -- null if 2nd cancel (immediate reset, no hold)
  cancel_count_at_event       int not null,
  -- Baja aplazada (2026-11-30, sin uso desde que se deshizo la permanencia ese mismo día): cuándo se pidió y
  -- cuándo dejó de estar programada.
  scheduled_at                timestamptz,
  withdrawn_at                timestamptz,
  -- Cuándo se reclamó para cerrarla (el cron solo retoma una committing de más de 15 min).
  claimed_at                  timestamptz
);

create index if not exists idx_cancellations_customer on cancellations(customer_id, confirmed_at desc nulls last);
create index if not exists idx_cancellations_scheduled on cancellations(seal_subscription_id)
  where scheduled_at is not null and status in ('scheduled','committing');
-- Como mucho una baja aplazada viva por sub (2026-11-30, arreglos; sin uso desde que se deshizo la permanencia).
create unique index if not exists uq_cancellations_scheduled_sub on cancellations(seal_subscription_id)
  where scheduled_at is not null and status in ('scheduled','committing');
create index if not exists idx_cancellations_release on cancellations(drops_release_at) where drops_release_at is not null;

create table if not exists email_logs (
  id                  uuid primary key default uuid_generate_v4(),
  customer_id         text not null,
  template_id         text not null,
  klaviyo_message_id  text,
  metadata            jsonb,
  sent_at             timestamptz not null default now()
);

create index if not exists idx_email_logs_customer on email_logs(customer_id, sent_at desc);

-- ============================================================
-- 5. Webhook idempotency
-- ============================================================

create table if not exists webhook_log (
  provider      text not null check (provider in ('shopify','seal','klaviyo')),
  event_id      text not null,
  topic         text not null,
  received_at   timestamptz not null default now(),
  processed_at  timestamptz,
  -- Raw body, for audit. Added 2026-07-28: without it, "who paused this
  -- subscription" was unanswerable from our own DB and took ~40 min of manual
  -- Seal API paging, even though Seal ships the answer in the payload's `log`
  -- array. See database/migrations/2026-07-28_webhook_payload_audit.sql.
  payload       jsonb,
  purge_after   timestamptz default (now() + interval '90 days'),
  primary key (provider, event_id)
);
-- Backfill for databases created before the payload column existed.
alter table webhook_log add column if not exists payload jsonb;
alter table webhook_log
  add column if not exists purge_after timestamptz
  default (now() + interval '90 days');

create index if not exists idx_webhook_log_topic on webhook_log(topic, received_at desc);
create index if not exists idx_webhook_log_purge
  on webhook_log (purge_after)
  where payload is not null;

-- ============================================================
-- 5b. Auth sessions
-- ============================================================
-- Maps an opaque session_id (issued after Customer Account API OAuth)
-- to a Shopify customer ID. Used by the portal API routes when the
-- request can't be authenticated via App Proxy (`logged_in_customer_id`)
-- — happens when the customer logged in through Customer Account API
-- and lacks a storefront session cookie.
--
-- The FE stores `session_id` in localStorage and sends it as
-- `Authorization: Bearer <session_id>` on every API call. Backend
-- middleware (`withCustomer`) tries App Proxy first, then this table.

create table if not exists auth_sessions (
  session_id     text primary key,           -- legacy PK, now stores the HASH too (no readers); redundant, pending drop
  session_id_hash text not null unique,       -- SHA-256 of raw token; this is the column code reads
  customer_id    text not null,
  email          text,                        -- TODO 2026-05-22: review whether still needed at rest
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null,
  -- We DO NOT persist Shopify access_token / refresh_token. The portal
  -- doesn't call Customer Account API directly — it uses Admin API
  -- server-side with our app token. The session is just a customer_id
  -- pointer with our own TTL semantics.
  last_used_at   timestamptz not null default now(),
  -- id_token is the OIDC id_token returned by Shopify during the OAuth
  -- callback. We persist it ONLY to decide between OIDC end_session vs
  -- storefront logout (id_token expires in ~10min so we check freshness).
  id_token       text
);

create index if not exists idx_auth_sessions_customer on auth_sessions(customer_id);
create index if not exists idx_auth_sessions_expires on auth_sessions(expires_at);

-- ============================================================
-- 5c. Charge-now idempotency lock
-- ============================================================
-- Short-lived per-subscription mutex so two near-simultaneous "charge now"
-- requests can't both reach Seal (defense-in-depth on top of Seal's own
-- "already scheduled" rejection). The route acquires this before calling Seal
-- and releases it in a finally; a stale row left by a crashed request is
-- self-healed after ~2 min. Acquisition is FAIL-OPEN — a lock-table error never
-- blocks a legitimate charge.
create table if not exists charge_now_locks (
  seal_subscription_id bigint primary key,
  customer_id          text not null,
  created_at           timestamptz not null default now()
);

-- Cada «Adelantar» que lanza el portal, para rescatarlo si la tarjeta lo rechaza
-- después de que Seal acepte el cobro (2026-10-14). Estados y motivo en
-- database/migrations/2026-10-14_charge_now_attempts.sql; diseño en
-- lib/charge-now-recovery.ts.
create table if not exists charge_now_attempts (
  id                    bigserial primary key,
  seal_subscription_id  text        not null,
  customer_id           text        not null,
  pre_charge_date       date,
  requested_at          timestamptz not null default now(),
  status                text        not null default 'requested'
    check (status in ('requested','handling','retry_scheduled','date_restored','succeeded',
                      'superseded','not_active','unhandled','sync_failed','expired')),
  failed_attempt_id     text unique,
  error_code            text,
  retry_date            date,
  handled_at            timestamptz,
  note                  text
);
create index if not exists charge_now_attempts_sub_requested_idx
  on charge_now_attempts (seal_subscription_id, requested_at desc);
create index if not exists charge_now_attempts_open_idx
  on charge_now_attempts (requested_at) where status = 'requested';

-- Lo que pasa DESPUÉS de reactivar o reanudar desde el portal (2026-10-14): el
-- cobro a mañana tras un impago y el aviso con la fecha buena, cuando Seal ya ha
-- regenerado el calendario. Estados en
-- database/migrations/2026-10-14_reactivation_followups.sql; diseño en
-- lib/reactivation.ts.
create table if not exists reactivation_followups (
  seal_subscription_id  text        primary key,
  customer_id           text        not null,
  kind                  text        not null check (kind in ('portal','unpaid','support','resume')),
  pull_to               date,
  extra                 jsonb       not null default '{}'::jsonb,
  status                text        not null default 'pending'
    check (status in ('pending','handling','done','failed','expired')),
  created_at            timestamptz not null default now(),
  handled_at            timestamptz,
  note                  text
);
create index if not exists reactivation_followups_pending_idx
  on reactivation_followups (created_at) where status = 'pending';

-- ============================================================
-- 6. RLS policies
-- ============================================================
-- Service role bypasses RLS; portal API routes always run with service role.
-- We enable RLS as a defense-in-depth so anon key cannot leak.

alter table subscriptions          enable row level security;
alter table subscription_changes   enable row level security;
alter table subscription_states    enable row level security;
alter table drops_events           enable row level security;
alter table drops_balances         enable row level security;
alter table claimed_rewards        enable row level security;
alter table referral_codes         enable row level security;
alter table referral_conversions   enable row level security;
alter table referral_rewards       enable row level security;
alter table events                 enable row level security;
alter table event_bookmarks        enable row level security;
alter table event_reservations     enable row level security;
alter table moments                enable row level security;
alter table stories                enable row level security;
alter table barcelona_waitlist     enable row level security;
alter table customer_preferences   enable row level security;
alter table cancellations          enable row level security;
alter table email_logs             enable row level security;
alter table webhook_log            enable row level security;
alter table auth_sessions          enable row level security;
alter table charge_now_locks       enable row level security;
alter table charge_now_attempts    enable row level security;
alter table reactivation_followups enable row level security;
-- NOTE: email_change_requests and rate_buckets are created in their own
-- migration files (database/migrations/2026-05-22_*.sql) and enable RLS
-- there. They are NOT created here, so don't add their ALTER statements to
-- this file or a fresh standalone run would fail. (Supabase flagged both as
-- rls_disabled on 2026-05-25; fixed 2026-05-27.)
-- Lo mismo con profile_survey_answers (database/migrations/2026-09-02_profile_survey.sql):
-- se crea allí y habilita RLS allí.

-- No public policies — all access via service role from API routes.
