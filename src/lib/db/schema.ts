/** Idempotent schema; applied automatically on first use (see db/index.ts). Append new statements to evolve it. */
export const SCHEMA_STATEMENTS: string[] = [
  `create table if not exists users (
    id uuid primary key default gen_random_uuid(),
    username text not null unique,
    full_name text not null,
    role text not null check (role in ('admin','worker','customer')),
    password_hash text not null,
    must_change_password boolean not null default true,
    active boolean not null default true,
    created_at timestamptz not null default now(),
    last_login_at timestamptz
  )`,
  // databases created before customer sign-up existed carry the old two-role check: widen it once
  `do $$ begin
    if not exists (select 1 from pg_constraint where conname = 'users_role_check' and pg_get_constraintdef(oid) like '%customer%') then
      alter table users drop constraint if exists users_role_check;
      alter table users add constraint users_role_check check (role in ('admin','worker','customer'));
    end if;
  end $$`,
  `create table if not exists sessions (
    token_hash text primary key,
    user_id uuid not null references users(id) on delete cascade,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null
  )`,
  `create index if not exists sessions_user_idx on sessions(user_id)`,
  `create table if not exists login_attempts (
    id bigserial primary key,
    username text not null,
    ip text not null,
    at timestamptz not null default now()
  )`,
  `create index if not exists login_attempts_user_idx on login_attempts(username, at)`,
  `create index if not exists login_attempts_ip_idx on login_attempts(ip, at)`,
  `create table if not exists jobs (
    id uuid primary key default gen_random_uuid(),
    title text not null,
    description text not null default '',
    location text not null default '',
    client text not null default '',
    status text not null default 'new' check (status in ('new','in_progress','on_hold','done')),
    priority text not null default 'normal' check (priority in ('normal','high','urgent')),
    start_date date,
    due_date date,
    audience text not null default 'all' check (audience in ('all','selected')),
    created_by uuid references users(id) on delete set null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  )`,
  `create table if not exists files (
    id uuid primary key default gen_random_uuid(),
    title text not null,
    description text not null default '',
    category text not null default 'other',
    filename text not null,
    mime text not null,
    size integer not null,
    data bytea not null,
    job_id uuid references jobs(id) on delete set null,
    audience text not null default 'all' check (audience in ('all','selected')),
    uploaded_by uuid references users(id) on delete set null,
    created_at timestamptz not null default now()
  )`,
  `create table if not exists grants (
    kind text not null check (kind in ('job','file')),
    item_id uuid not null,
    user_id uuid not null references users(id) on delete cascade,
    primary key (kind, item_id, user_id)
  )`,
  `create table if not exists posts (
    id uuid primary key default gen_random_uuid(),
    author_id uuid not null references users(id) on delete cascade,
    title text not null default '',
    body text not null,
    pinned boolean not null default false,
    created_at timestamptz not null default now()
  )`,
  `create index if not exists posts_created_idx on posts(created_at desc)`,
  `create table if not exists comments (
    id uuid primary key default gen_random_uuid(),
    post_id uuid not null references posts(id) on delete cascade,
    author_id uuid not null references users(id) on delete cascade,
    body text not null,
    created_at timestamptz not null default now()
  )`,
  `create index if not exists comments_post_idx on comments(post_id, created_at)`,
  // Job workers, expenses, payments, applications and notifications. One guarded block: all or nothing, a no-op once applied.
  // Money is stored in whole centimes. "restrict" keeps payment history: a user or job with money cannot be deleted.
  `do $$ begin
    if to_regclass('notifications') is null then
      alter table jobs add column if not exists price_centimes bigint check (price_centimes > 0);
      alter table jobs add column if not exists open boolean not null default false;
      create table job_workers (
        job_id uuid not null references jobs(id) on delete cascade,
        user_id uuid not null references users(id) on delete cascade,
        share_bp integer not null check (share_bp between 1 and 10000),
        primary key (job_id, user_id)
      );
      create index job_workers_user_idx on job_workers(user_id);
      create table job_applications (
        job_id uuid not null references jobs(id) on delete cascade,
        user_id uuid not null references users(id) on delete cascade,
        created_at timestamptz not null default now(),
        primary key (job_id, user_id)
      );
      create table job_expenses (
        id uuid primary key default gen_random_uuid(),
        job_id uuid not null references jobs(id) on delete restrict,
        what text not null,
        amount bigint not null check (amount > 0),
        spent_on date not null,
        paid_by uuid not null references users(id) on delete restrict,
        confirmed boolean not null default false,
        created_by uuid references users(id) on delete set null,
        created_at timestamptz not null default now()
      );
      create index job_expenses_job_idx on job_expenses(job_id);
      create index job_expenses_payer_idx on job_expenses(paid_by);
      create table job_receipts (
        expense_id uuid primary key references job_expenses(id) on delete cascade,
        filename text not null,
        mime text not null,
        data bytea not null
      );
      create table job_payments (
        id uuid primary key default gen_random_uuid(),
        job_id uuid not null references jobs(id) on delete restrict,
        user_id uuid not null references users(id) on delete restrict,
        amount bigint not null check (amount > 0),
        paid_on date not null,
        created_by uuid references users(id) on delete set null,
        created_at timestamptz not null default now()
      );
      create index job_payments_job_idx on job_payments(job_id);
      create table notifications (
        id uuid primary key default gen_random_uuid(),
        user_id uuid not null references users(id) on delete cascade,
        kind text not null check (kind in ('job_added','app_accepted','app_declined','application','expense')),
        job_id uuid not null references jobs(id) on delete cascade,
        actor_id uuid references users(id) on delete cascade,
        expense_id uuid references job_expenses(id) on delete cascade,
        read boolean not null default false,
        created_at timestamptz not null default now()
      );
      create index notifications_user_idx on notifications(user_id, created_at desc);
    end if;
  end $$`,
  // what kind of expense it is, apart from the text that says what was bought
  `do $$ begin
    if not exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'job_expenses' and column_name = 'type') then
      alter table job_expenses add column if not exists type text not null default '';
    end if;
  end $$`,
  // labour: the worker who received the money; it is an advance on what they are owed
  `do $$ begin
    if not exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'job_expenses' and column_name = 'received_by') then
      alter table job_expenses add column if not exists received_by uuid references users(id) on delete restrict;
      create index if not exists job_expenses_receiver_idx on job_expenses(received_by);
    end if;
  end $$`,
  // the admin or worker who handed over a payment; null = the company vault
  `do $$ begin
    if not exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'job_payments' and column_name = 'paid_from') then
      alter table job_payments add column if not exists paid_from uuid references users(id) on delete restrict;
      create index if not exists job_payments_giver_idx on job_payments(paid_from);
    end if;
  end $$`,
  // the admin or worker who received the customer's money; null = the company vault
  `do $$ begin
    if not exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'jobs' and column_name = 'price_to') then
      alter table jobs add column if not exists price_to uuid references users(id) on delete restrict;
    end if;
  end $$`,
  // "cash it": a payer asks for a confirmed expense back; the payment that answers it carries expense_id. The company vault: money put in (+) or taken out (−)
  `do $$ begin
    if to_regclass('vault_moves') is null then
      alter table job_expenses add column if not exists cash_requested_at timestamptz;
      alter table job_payments add column if not exists expense_id uuid unique references job_expenses(id) on delete restrict;
      alter table notifications drop constraint if exists notifications_kind_check;
      alter table notifications add constraint notifications_kind_check check (kind in ('job_added','app_accepted','app_declined','application','expense','cash_request','cash_paid','cash_declined'));
      create table vault_moves (
        id uuid primary key default gen_random_uuid(),
        amount bigint not null check (amount <> 0),
        user_id uuid references users(id) on delete restrict,
        note text not null default '',
        moved_on date not null,
        created_by uuid references users(id) on delete set null,
        created_at timestamptz not null default now()
      );
    end if;
  end $$`,
  // the first administrator used to be called "Administrateur"; use the username until a real name is entered
  `update users set full_name = initcap(username) where role = 'admin' and full_name = 'Administrateur'`,
];
