-- C2B (Paybill) payments: account numbers, a transaction log with an "unallocated" safety net, and a
-- record of Safaricom URL registrations.
--
-- Safaricom's newer (v2) C2B messages carry a hashed/masked phone number, so tenants can no longer be
-- recognised by phone. Every tenant now gets a short numeric account number (1001, 1002, ...) unique within
-- their organisation, which they type in the Paybill's "Account" field. Payments that can't be matched to a
-- tenant (or whose tenant has no open invoice) are kept in c2b_transactions for manual allocation instead of
-- being dropped.

-- 1. Tenant account numbers -------------------------------------------------------------------
alter table public.tenants add column if not exists account_no text not null default '';

create or replace function public.trg_assign_tenant_account_no()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_next int;
begin
  if new.account_no is null or btrim(new.account_no) = '' then
    perform pg_advisory_xact_lock(hashtext('tenant_account_no:' || new.org_id::text));
    select coalesce(max(case when account_no ~ '^[0-9]{1,9}$' then account_no::int end), 1000) + 1
      into v_next from tenants where org_id = new.org_id;
    new.account_no := v_next::text;
  else
    new.account_no := btrim(new.account_no);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_tenant_account_no on public.tenants;
create trigger trg_tenant_account_no before insert on public.tenants
  for each row execute function public.trg_assign_tenant_account_no();

with numbered as (
  select id, 1000 + row_number() over (partition by org_id order by created_at, id) as n
  from public.tenants
  where account_no = ''
)
update public.tenants t set account_no = numbered.n::text from numbered where t.id = numbered.id;

create unique index if not exists tenants_org_account_no_key on public.tenants (org_id, account_no);

revoke execute on function public.trg_assign_tenant_account_no() from public, anon, authenticated;

-- 2. Incoming C2B payments ----------------------------------------------------------------------
create table if not exists public.c2b_transactions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  trans_id text not null,
  trans_time text,
  amount numeric(12,2) not null,
  bill_ref text,
  msisdn text,
  payer_name text,
  shortcode text,
  status text not null default 'received' check (status in ('received', 'matched', 'unmatched', 'no_invoice', 'allocated')),
  match_method text,
  tenant_id uuid references public.tenants(id) on delete set null,
  payment_id uuid references public.payments(id) on delete set null,
  raw jsonb,
  created_at timestamptz not null default now(),
  unique (org_id, trans_id)
);
create index if not exists c2b_transactions_org_status_idx on public.c2b_transactions (org_id, status, created_at desc);

alter table public.c2b_transactions enable row level security;
drop policy if exists c2b_transactions_read on public.c2b_transactions;
create policy c2b_transactions_read on public.c2b_transactions
  for select to authenticated
  using (public.has_org_role(org_id, array['owner', 'admin', 'accountant', 'manager']::public.member_role[]));
drop policy if exists c2b_transactions_update on public.c2b_transactions;
create policy c2b_transactions_update on public.c2b_transactions
  for update to authenticated
  using (public.has_org_role(org_id, array['owner', 'admin', 'accountant', 'manager']::public.member_role[]))
  with check (public.has_org_role(org_id, array['owner', 'admin', 'accountant', 'manager']::public.member_role[]));
revoke all on public.c2b_transactions from anon;
revoke insert, delete on public.c2b_transactions from authenticated;

-- 3. Safaricom URL registration history ----------------------------------------------------------
create table if not exists public.c2b_registrations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  shortcode text not null,
  environment text not null,
  api_version text not null,
  status text not null check (status in ('registered', 'failed')),
  message text,
  origin text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists c2b_registrations_org_idx on public.c2b_registrations (org_id, created_at desc);

alter table public.c2b_registrations enable row level security;
drop policy if exists c2b_registrations_read on public.c2b_registrations;
create policy c2b_registrations_read on public.c2b_registrations
  for select to authenticated
  using (public.has_org_role(org_id, array['owner', 'admin']::public.member_role[]));
drop policy if exists c2b_registrations_insert on public.c2b_registrations;
create policy c2b_registrations_insert on public.c2b_registrations
  for insert to authenticated
  with check (public.has_org_role(org_id, array['owner', 'admin']::public.member_role[]));
revoke all on public.c2b_registrations from anon;
revoke update, delete on public.c2b_registrations from authenticated;
