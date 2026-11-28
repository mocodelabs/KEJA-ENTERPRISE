-- Platform billing: KEJA Enterprise (MoCode Labs) charges each organisation, monthly, per tenant
-- registered on its account — KSh 100 for direct owners/landlords, KSh 20 for property managers
-- (rates live in platform_billing_settings). Paid via M-Pesa STK Push (Daraja).
--
--  * Invoices are raised on the 1st for the month just ended, counting the tenants on the account
--    at month-end. Due `invoice_due_days` after issue; the account is suspended (read-only)
--    `suspend_after_days` after the due date until the bill is paid.
--  * Suspension is enforced by a trigger on every org-scoped table, so no code path can bypass it.
--    Server-side callers (service role: tenant payment webhooks, scheduled jobs) are not blocked,
--    so a suspended landlord still has their tenants' rent recorded.
--  * All payment-state changes go through SECURITY DEFINER functions executable only by the
--    service role (used by the Next.js server after it authorises the user). Clients can only read
--    their own invoices — they can never mark anything paid.
--  * Billing-exempt organisations (the public demo, complimentary accounts) are never invoiced or suspended.

alter table public.organizations add column if not exists billing_exempt boolean not null default false;

create table if not exists public.platform_billing_settings (
  id boolean primary key default true check (id),
  manager_rate_per_tenant numeric(10,2) not null default 20,
  owner_rate_per_tenant numeric(10,2) not null default 100,
  invoice_due_days int not null default 7,
  suspend_after_days int not null default 7,
  -- First billed period. Earlier months are free; the first invoice appears the month after this starts.
  billing_starts_on date not null default date '2026-12-01',
  updated_at timestamptz not null default now()
);
insert into public.platform_billing_settings (id) values (true) on conflict (id) do nothing;

create table if not exists public.platform_invoices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  invoice_no text not null,
  period_start date not null,
  period_end date not null,
  tenant_count int not null,
  rate_per_tenant numeric(10,2) not null,
  amount numeric(12,2) not null,
  status text not null default 'pending' check (status in ('pending', 'paid', 'void')),
  due_date date not null,
  issued_at timestamptz not null default now(),
  paid_at timestamptz,
  paid_receipt text,
  unique (org_id, period_start)
);
create index if not exists platform_invoices_org_idx on public.platform_invoices (org_id, period_start desc);

create table if not exists public.platform_payment_attempts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  invoice_id uuid not null references public.platform_invoices(id) on delete cascade,
  phone text not null,
  amount numeric(12,2) not null,
  provider text not null,
  callback_token text not null unique,
  checkout_request_id text unique,
  merchant_request_id text,
  status text not null default 'initiated' check (status in ('initiated', 'pending', 'succeeded', 'failed')),
  result_code int,
  result_desc text,
  mpesa_receipt text,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists platform_payment_attempts_invoice_idx on public.platform_payment_attempts (invoice_id);

alter table public.platform_billing_settings enable row level security;
alter table public.platform_invoices enable row level security;
alter table public.platform_payment_attempts enable row level security;

drop policy if exists platform_billing_settings_read on public.platform_billing_settings;
create policy platform_billing_settings_read on public.platform_billing_settings
  for select to authenticated using (true);

drop policy if exists platform_invoices_read on public.platform_invoices;
create policy platform_invoices_read on public.platform_invoices
  for select to authenticated
  using (public.has_org_role(org_id, array['owner', 'admin', 'accountant']::public.member_role[]));

-- Attempts hold the callback token: no client access at all (service role only).
revoke all on public.platform_payment_attempts from anon, authenticated;
revoke insert, update, delete on public.platform_invoices from anon, authenticated;
revoke insert, update, delete on public.platform_billing_settings from anon, authenticated;
revoke all on public.platform_invoices from anon;
revoke all on public.platform_billing_settings from anon;

-- ---------------------------------------------------------------------------------------------
-- Suspension
-- ---------------------------------------------------------------------------------------------
create or replace function public.org_is_suspended(p_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from organizations o where o.id = p_org_id and not o.billing_exempt)
     and exists (
       select 1
       from platform_invoices i
       cross join platform_billing_settings s
       where i.org_id = p_org_id
         and i.status = 'pending'
         and i.due_date + s.suspend_after_days < current_date
     );
$$;

create or replace function public.billing_write_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org uuid;
begin
  if tg_op = 'DELETE' then
    v_org := old.org_id;
  else
    v_org := new.org_id;
  end if;

  -- Only signed-in users are restricted; service-role callers (tenant payment webhooks, scheduled
  -- jobs) and direct database sessions are not.
  if auth.role() = 'authenticated' and public.org_is_suspended(v_org) then
    raise exception 'Your KEJA Enterprise account is suspended because a bill is overdue. Pay it under Settings > Billing to continue.';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

do $$
declare
  r record;
begin
  for r in
    select c.table_name
    from information_schema.columns c
    join information_schema.tables t
      on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
    where c.table_schema = 'public'
      and c.column_name = 'org_id'
      and c.table_name <> 'org_members'
      and c.table_name not like 'platform\_%'
  loop
    execute format('drop trigger if exists trg_billing_write_guard on public.%I', r.table_name);
    execute format(
      'create trigger trg_billing_write_guard before insert or update or delete on public.%I
         for each row execute function public.billing_write_guard()', r.table_name);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Status for the signed-in user's organisation (banner + billing page)
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_org_billing_status(p_org_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_exempt boolean;
  v_pending_count int;
  v_pending_amount numeric;
  v_next_due date;
  v_overdue_count int;
  v_suspend_days int;
begin
  if not is_org_member(p_org_id) then
    raise exception 'Not authorised for this organisation';
  end if;

  select billing_exempt into v_exempt from organizations where id = p_org_id;
  select suspend_after_days into v_suspend_days from platform_billing_settings;

  select count(*), coalesce(sum(amount), 0), min(due_date),
         count(*) filter (where due_date < current_date)
    into v_pending_count, v_pending_amount, v_next_due, v_overdue_count
    from platform_invoices
    where org_id = p_org_id and status = 'pending';

  return jsonb_build_object(
    'exempt', coalesce(v_exempt, false),
    'suspended', org_is_suspended(p_org_id),
    'pending_count', v_pending_count,
    'pending_amount', v_pending_amount,
    'next_due_date', v_next_due,
    'overdue_count', v_overdue_count,
    'suspends_on', case when v_next_due is null then null else v_next_due + v_suspend_days + 1 end
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Monthly invoicing
-- ---------------------------------------------------------------------------------------------
create or replace function public.generate_platform_invoices(p_period_start date default null)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  s platform_billing_settings%rowtype;
  v_start date;
  v_end date;
  v_count int;
begin
  select * into s from platform_billing_settings;
  v_start := coalesce(p_period_start, (date_trunc('month', current_date) - interval '1 month')::date);
  v_end := (v_start + interval '1 month' - interval '1 day')::date;

  if v_start < s.billing_starts_on then
    return 0;
  end if;

  with ins as (
    insert into platform_invoices (org_id, invoice_no, period_start, period_end, tenant_count, rate_per_tenant, amount, due_date)
    select o.id,
           'KB' || to_char(v_start, 'YYMM') || '-' || upper(substr(replace(o.id::text, '-', ''), 1, 4)),
           v_start, v_end, c.n,
           case o.org_type when 'owner_direct' then s.owner_rate_per_tenant else s.manager_rate_per_tenant end,
           c.n * case o.org_type when 'owner_direct' then s.owner_rate_per_tenant else s.manager_rate_per_tenant end,
           current_date + s.invoice_due_days
    from organizations o
    cross join lateral (
      select count(*)::int as n from tenants t where t.org_id = o.id and t.created_at < (v_end + 1)
    ) c
    where not o.billing_exempt and c.n > 0
    on conflict (org_id, period_start) do nothing
    returning 1
  )
  select count(*) into v_count from ins;

  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- M-Pesa STK Push payment lifecycle (service role only)
-- ---------------------------------------------------------------------------------------------
create or replace function public.platform_begin_payment(p_org_id uuid, p_invoice_id uuid, p_phone text, p_provider text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  inv platform_invoices%rowtype;
  a platform_payment_attempts%rowtype;
begin
  select * into inv from platform_invoices where id = p_invoice_id and org_id = p_org_id for update;
  if not found then
    raise exception 'Invoice not found';
  end if;
  if inv.status <> 'pending' then
    raise exception 'This invoice is not awaiting payment';
  end if;

  insert into platform_payment_attempts (org_id, invoice_id, phone, amount, provider, callback_token)
    values (p_org_id, inv.id, p_phone, inv.amount, p_provider, encode(extensions.gen_random_bytes(24), 'hex'))
    returning * into a;

  return jsonb_build_object('attempt_id', a.id, 'token', a.callback_token, 'amount', a.amount, 'invoice_no', inv.invoice_no);
end;
$$;

create or replace function public.platform_attach_checkout(p_attempt_id uuid, p_checkout_request_id text, p_merchant_request_id text)
returns void
language sql
security definer
set search_path = public
as $$
  update platform_payment_attempts
     set checkout_request_id = p_checkout_request_id, merchant_request_id = p_merchant_request_id, status = 'pending'
   where id = p_attempt_id and status = 'initiated';
$$;

create or replace function public.platform_fail_attempt(p_attempt_id uuid, p_desc text)
returns void
language sql
security definer
set search_path = public
as $$
  update platform_payment_attempts
     set status = 'failed', result_desc = left(p_desc, 300), completed_at = now()
   where id = p_attempt_id and status in ('initiated', 'pending');
$$;

create or replace function public.platform_attempt_status(p_org_id uuid, p_attempt_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('status', a.status, 'result_desc', a.result_desc, 'invoice_status', i.status, 'receipt', a.mpesa_receipt)
  from platform_payment_attempts a
  join platform_invoices i on i.id = a.invoice_id
  where a.id = p_attempt_id and a.org_id = p_org_id;
$$;

-- Applies a Daraja STK Push callback. Matched by the unguessable per-attempt token AND the
-- CheckoutRequestID Daraja returned to our server; idempotent; the paid amount must cover the invoice.
create or replace function public.platform_apply_mpesa_callback(p_token text, p_payload jsonb)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  cb jsonb := p_payload -> 'Body' -> 'stkCallback';
  v_checkout text := cb ->> 'CheckoutRequestID';
  v_code int := nullif(cb ->> 'ResultCode', '')::int;
  v_desc text := cb ->> 'ResultDesc';
  a platform_payment_attempts%rowtype;
  v_amount numeric;
  v_receipt text;
begin
  if cb is null or v_checkout is null then
    return 'ignored';
  end if;

  select * into a from platform_payment_attempts
    where callback_token = p_token and checkout_request_id = v_checkout
    for update;
  if not found then
    return 'unknown';
  end if;
  if a.status = 'succeeded' then
    return 'duplicate';
  end if;

  if v_code is distinct from 0 then
    update platform_payment_attempts
       set status = 'failed', result_code = v_code, result_desc = left(v_desc, 300), completed_at = now()
     where id = a.id;
    return 'failed';
  end if;

  select (i ->> 'Value')::numeric into v_amount
    from jsonb_array_elements(cb -> 'CallbackMetadata' -> 'Item') i where i ->> 'Name' = 'Amount';
  select i ->> 'Value' into v_receipt
    from jsonb_array_elements(cb -> 'CallbackMetadata' -> 'Item') i where i ->> 'Name' = 'MpesaReceiptNumber';

  if v_amount is null or v_amount < a.amount then
    update platform_payment_attempts
       set status = 'failed', result_code = v_code, completed_at = now(),
           result_desc = 'Amount received (' || coalesce(v_amount::text, 'unknown') || ') does not cover the invoice (' || a.amount || ')'
     where id = a.id;
    return 'amount_mismatch';
  end if;

  update platform_payment_attempts
     set status = 'succeeded', result_code = v_code, result_desc = left(v_desc, 300),
         mpesa_receipt = v_receipt, completed_at = now()
   where id = a.id;

  update platform_invoices
     set status = 'paid', paid_at = now(), paid_receipt = v_receipt
   where id = a.invoice_id and status = 'pending';

  return 'ok';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Privileges: internal functions are service-role only; the status RPC is for signed-in members.
-- ---------------------------------------------------------------------------------------------
revoke execute on function public.org_is_suspended(uuid) from public, anon, authenticated;
revoke execute on function public.billing_write_guard() from public, anon, authenticated;
revoke execute on function public.generate_platform_invoices(date) from public, anon, authenticated;
revoke execute on function public.platform_begin_payment(uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function public.platform_attach_checkout(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.platform_fail_attempt(uuid, text) from public, anon, authenticated;
revoke execute on function public.platform_attempt_status(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.platform_apply_mpesa_callback(text, jsonb) from public, anon, authenticated;
grant execute on function public.platform_begin_payment(uuid, uuid, text, text) to service_role;
grant execute on function public.platform_attach_checkout(uuid, text, text) to service_role;
grant execute on function public.platform_fail_attempt(uuid, text) to service_role;
grant execute on function public.platform_attempt_status(uuid, uuid) to service_role;
grant execute on function public.platform_apply_mpesa_callback(text, jsonb) to service_role;

revoke execute on function public.get_org_billing_status(uuid) from public, anon;
grant execute on function public.get_org_billing_status(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The public demo workspace is complimentary: never invoiced, never suspended.
-- ---------------------------------------------------------------------------------------------
create or replace function public.reset_demo_data()
returns uuid
language plpgsql
security definer
set search_path = public
as $fn$
declare
  c_uid constant uuid := 'd3000000-0000-4000-8000-000000000001';
  c_email constant text := 'demo@keja-demo.local';
  c_password constant text := 'KejaDemo#2026';
  v_org uuid;
begin
  delete from organizations where id in (
    select m.org_id from org_members m join auth.users u on u.id = m.user_id
    where u.email = c_email and u.id <> c_uid);
  delete from auth.users where email = c_email and id <> c_uid;

  if not exists (select 1 from auth.users where id = c_uid) then
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                            raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                            confirmation_token, recovery_token, email_change, email_change_token_new)
      values ('00000000-0000-0000-0000-000000000000', c_uid, 'authenticated', 'authenticated', c_email,
              extensions.crypt(c_password, extensions.gen_salt('bf')), now(),
              '{"provider":"email","providers":["email"]}', '{"full_name":"Demo Visitor"}', now(), now(), '', '', '', '');
  else
    update auth.users
      set email = c_email,
          encrypted_password = extensions.crypt(c_password, extensions.gen_salt('bf')),
          email_confirmed_at = coalesce(email_confirmed_at, now()),
          raw_app_meta_data = '{"provider":"email","providers":["email"]}',
          raw_user_meta_data = '{"full_name":"Demo Visitor"}',
          banned_until = null,
          updated_at = now()
      where id = c_uid;
  end if;

  delete from auth.identities where user_id = c_uid;
  insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (gen_random_uuid(), c_uid, c_uid::text, jsonb_build_object('sub', c_uid::text, 'email', c_email),
            'email', now(), now(), now());

  delete from organizations where id in (select org_id from org_members where user_id = c_uid);

  perform set_config('request.jwt.claims',
                     json_build_object('sub', c_uid::text, 'role', 'authenticated')::text, true);
  v_org := create_organization('Demo Property Management', 'manager', null, null);
  update organizations set billing_exempt = true where id = v_org;
  perform seed_demo_data(v_org);
  perform set_config('request.jwt.claims', '', true);

  return v_org;
end;
$fn$;

revoke execute on function public.reset_demo_data() from public, anon, authenticated;

-- Invoice on the 1st of each month (02:00 UTC) for the month just ended.
select cron.schedule('keja-platform-billing', '0 2 1 * *', $$select public.generate_platform_invoices()$$);

select public.reset_demo_data();
