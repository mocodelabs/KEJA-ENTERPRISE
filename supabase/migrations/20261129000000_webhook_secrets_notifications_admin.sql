-- 1. Per-organisation secret for the tenant-payment webhooks (M-Pesa C2B / bank). The URL Safaricom or
--    the bank calls now includes the secret, so knowing an organisation's id is no longer enough to post
--    payments to it. Owners/admins can read and rotate their organisation's secret.
-- 2. Billing notifications (SMS + email) via an outbox table, filled daily by pg_cron and drained by a
--    scheduled Next.js route that has the SMS/email credentials.
-- 3. Platform admin: a small allow-list of MoCode Labs staff plus SECURITY DEFINER functions (all check
--    the caller is an admin; every change is written to an audit log) that power the /admin pages.

-- ---------------------------------------------------------------------------------------------
-- 1. Webhook secrets
-- ---------------------------------------------------------------------------------------------
create table if not exists public.org_webhook_secrets (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  secret text not null default encode(extensions.gen_random_bytes(24), 'hex'),
  rotated_at timestamptz not null default now()
);
alter table public.org_webhook_secrets enable row level security;

drop policy if exists org_webhook_secrets_read on public.org_webhook_secrets;
create policy org_webhook_secrets_read on public.org_webhook_secrets
  for select to authenticated
  using (public.has_org_role(org_id, array['owner', 'admin']::public.member_role[]));

revoke all on public.org_webhook_secrets from anon;
revoke insert, update, delete on public.org_webhook_secrets from authenticated;

insert into public.org_webhook_secrets (org_id) select id from public.organizations on conflict do nothing;

create or replace function public.trg_create_org_webhook_secret()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into org_webhook_secrets (org_id) values (new.id) on conflict do nothing;
  return new;
end;
$$;

drop trigger if exists trg_org_webhook_secret on public.organizations;
create trigger trg_org_webhook_secret after insert on public.organizations
  for each row execute function public.trg_create_org_webhook_secret();

create or replace function public.rotate_org_webhook_secret(p_org_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_secret text;
begin
  if not has_org_role(p_org_id, array['owner', 'admin']::member_role[]) then
    raise exception 'Only an owner or admin can regenerate the webhook secret';
  end if;

  insert into org_webhook_secrets (org_id) values (p_org_id)
    on conflict (org_id) do update
      set secret = encode(extensions.gen_random_bytes(24), 'hex'), rotated_at = now()
    returning secret into v_secret;

  return v_secret;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Notifications outbox
-- ---------------------------------------------------------------------------------------------
create table if not exists public.platform_notifications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  invoice_id uuid not null references public.platform_invoices(id) on delete cascade,
  kind text not null check (kind in ('invoice_issued', 'due_soon', 'overdue', 'suspended', 'paid')),
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts int not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  unique (invoice_id, kind)
);
create index if not exists platform_notifications_status_idx on public.platform_notifications (status, created_at);
alter table public.platform_notifications enable row level security;
revoke all on public.platform_notifications from anon, authenticated;

-- Queues the notifications that are due today. One row per (invoice, kind), so nothing is ever sent twice.
create or replace function public.platform_enqueue_notifications()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  s platform_billing_settings%rowtype;
  v_count int;
begin
  select * into s from platform_billing_settings;

  with cand as (
    select i.org_id, i.id as invoice_id, k.kind
    from platform_invoices i
    join organizations o on o.id = i.org_id and not o.billing_exempt
    cross join lateral (values
      ('invoice_issued', true),
      ('due_soon', current_date >= i.due_date - 2 and current_date <= i.due_date),
      ('overdue', current_date > i.due_date),
      ('suspended', current_date > i.due_date + s.suspend_after_days)
    ) as k(kind, due_today)
    where i.status = 'pending' and k.due_today
  ), ins as (
    insert into platform_notifications (org_id, invoice_id, kind)
    select org_id, invoice_id, kind from cand
    on conflict (invoice_id, kind) do nothing
    returning 1
  )
  select count(*) into v_count from ins;

  return v_count;
end;
$$;

-- Hands the sender a batch of notifications (with recipients) and marks them in-flight.
create or replace function public.platform_claim_notifications(p_limit int default 50)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result jsonb;
begin
  -- Anything about an invoice that has since been paid or voided is moot (except the receipt itself).
  update platform_notifications n
     set status = 'skipped', last_error = 'invoice no longer pending'
    from platform_invoices i
   where i.id = n.invoice_id and n.kind <> 'paid' and i.status <> 'pending'
     and n.status in ('pending', 'sending');

  with c as (
    select n.id
    from platform_notifications n
    where (n.status = 'pending' or (n.status = 'sending' and n.claimed_at < now() - interval '15 minutes'))
      and n.attempts < 5
    order by n.created_at
    limit p_limit
    for update skip locked
  ), u as (
    update platform_notifications n
       set status = 'sending', claimed_at = now(), attempts = n.attempts + 1
      from c
     where n.id = c.id
    returning n.*
  )
  select coalesce(jsonb_agg(
           jsonb_build_object(
             'id', u.id,
             'kind', u.kind,
             'org_name', o.name,
             'invoice_no', i.invoice_no,
             'period_start', i.period_start,
             'period_end', i.period_end,
             'tenant_count', i.tenant_count,
             'rate', i.rate_per_tenant,
             'amount', i.amount,
             'due_date', i.due_date,
             'suspends_on', i.due_date + s.suspend_after_days + 1,
             'paid_receipt', i.paid_receipt,
             'recipients', (
               select coalesce(jsonb_agg(jsonb_build_object('name', m.full_name, 'phone', m.phone, 'email', au.email)), '[]'::jsonb)
               from org_members m
               join auth.users au on au.id = m.user_id
               where m.org_id = u.org_id and m.role in ('owner', 'admin', 'accountant')
             )
           ) order by u.created_at), '[]'::jsonb)
    into v_result
    from u
    join platform_invoices i on i.id = u.invoice_id
    join organizations o on o.id = u.org_id
    cross join platform_billing_settings s;

  return v_result;
end;
$$;

create or replace function public.platform_mark_notification(p_id uuid, p_status text, p_error text default null)
returns void
language sql
security definer
set search_path = public
as $$
  update platform_notifications
     set status = case when p_status = 'failed' and attempts < 5 then 'pending' else p_status end,
         last_error = left(p_error, 300),
         sent_at = case when p_status = 'sent' then now() else sent_at end
   where id = p_id;
$$;

-- A payment also queues a receipt notification.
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

  insert into platform_notifications (org_id, invoice_id, kind)
    values (a.org_id, a.invoice_id, 'paid')
    on conflict (invoice_id, kind) do nothing;

  return 'ok';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. Platform admin
-- ---------------------------------------------------------------------------------------------
create table if not exists public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now(),
  added_by uuid
);
create table if not exists public.platform_admin_actions (
  id bigint generated always as identity primary key,
  actor uuid,
  actor_email text,
  action text not null,
  target text,
  details jsonb,
  created_at timestamptz not null default now()
);
alter table public.platform_admins enable row level security;
alter table public.platform_admin_actions enable row level security;
revoke all on public.platform_admins from anon, authenticated;
revoke all on public.platform_admin_actions from anon, authenticated;

create or replace function public.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from platform_admins where user_id = auth.uid());
$$;

create or replace function public._require_platform_admin()
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not is_platform_admin() then
    raise exception 'Not authorised';
  end if;
end;
$$;

create or replace function public._log_admin_action(p_action text, p_target text, p_details jsonb default null)
returns void
language sql
security definer
set search_path = public
as $$
  insert into platform_admin_actions (actor, actor_email, action, target, details)
  values (auth.uid(), (select email from auth.users where id = auth.uid()), p_action, p_target, p_details);
$$;

create or replace function public.admin_billing_overview()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s platform_billing_settings%rowtype;
begin
  perform _require_platform_admin();
  select * into s from platform_billing_settings;

  return jsonb_build_object(
    'collected_this_month', (select coalesce(sum(amount), 0) from platform_invoices where status = 'paid' and paid_at >= date_trunc('month', now())),
    'collected_all_time', (select coalesce(sum(amount), 0) from platform_invoices where status = 'paid'),
    'outstanding', (select coalesce(sum(amount), 0) from platform_invoices where status = 'pending'),
    'outstanding_count', (select count(*) from platform_invoices where status = 'pending'),
    'overdue', (select coalesce(sum(amount), 0) from platform_invoices where status = 'pending' and due_date < current_date),
    'overdue_count', (select count(*) from platform_invoices where status = 'pending' and due_date < current_date),
    'suspended_orgs', (select count(*) from organizations o where org_is_suspended(o.id)),
    'orgs_total', (select count(*) from organizations),
    'orgs_billable', (select count(*) from organizations where not billing_exempt),
    'orgs_exempt', (select count(*) from organizations where billing_exempt),
    'billable_tenants', (select count(*) from tenants t join organizations o on o.id = t.org_id where not o.billing_exempt),
    'estimated_monthly', (
      select coalesce(sum(c.n * case o.org_type when 'owner_direct' then s.owner_rate_per_tenant else s.manager_rate_per_tenant end), 0)
      from organizations o
      cross join lateral (select count(*) as n from tenants t where t.org_id = o.id) c
      where not o.billing_exempt),
    'notifications_pending', (select count(*) from platform_notifications where status in ('pending', 'sending')),
    'notifications_failed', (select count(*) from platform_notifications where status = 'failed'),
    'billing_starts_on', s.billing_starts_on
  );
end;
$$;

create or replace function public.admin_list_organizations(p_limit int default 20, p_offset int default 0)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s platform_billing_settings%rowtype;
begin
  perform _require_platform_admin();
  select * into s from platform_billing_settings;

  return jsonb_build_object(
    'total', (select count(*) from organizations),
    'rows', coalesce((
      select jsonb_agg(r order by (r ->> 'created_at') desc)
      from (
        select jsonb_build_object(
          'id', o.id,
          'name', o.name,
          'org_type', o.org_type,
          'billing_exempt', o.billing_exempt,
          'created_at', o.created_at,
          'tenants', c.n,
          'rate', case o.org_type when 'owner_direct' then s.owner_rate_per_tenant else s.manager_rate_per_tenant end,
          'estimated_monthly', case when o.billing_exempt then 0
             else c.n * case o.org_type when 'owner_direct' then s.owner_rate_per_tenant else s.manager_rate_per_tenant end end,
          'outstanding', (select coalesce(sum(i.amount), 0) from platform_invoices i where i.org_id = o.id and i.status = 'pending'),
          'suspended', org_is_suspended(o.id),
          'owner_email', (select au.email from org_members m join auth.users au on au.id = m.user_id
                          where m.org_id = o.id and m.role = 'owner' order by m.created_at limit 1)
        ) as r
        from organizations o
        cross join lateral (select count(*) as n from tenants t where t.org_id = o.id) c
        order by o.created_at desc
        limit p_limit offset p_offset
      ) q), '[]'::jsonb)
  );
end;
$$;

create or replace function public.admin_list_invoices(p_status text default 'all', p_limit int default 20, p_offset int default 0)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform _require_platform_admin();

  return jsonb_build_object(
    'total', (select count(*) from platform_invoices i where
        p_status = 'all' or (p_status = 'overdue' and i.status = 'pending' and i.due_date < current_date)
        or (p_status = i.status and p_status <> 'overdue')),
    'rows', coalesce((
      select jsonb_agg(r)
      from (
        select jsonb_build_object(
          'id', i.id, 'org_id', i.org_id, 'org_name', o.name, 'invoice_no', i.invoice_no,
          'period_start', i.period_start, 'period_end', i.period_end, 'tenant_count', i.tenant_count,
          'rate', i.rate_per_tenant, 'amount', i.amount, 'status', i.status, 'due_date', i.due_date,
          'overdue', (i.status = 'pending' and i.due_date < current_date),
          'issued_at', i.issued_at, 'paid_at', i.paid_at, 'paid_receipt', i.paid_receipt
        ) as r
        from platform_invoices i
        join organizations o on o.id = i.org_id
        where p_status = 'all' or (p_status = 'overdue' and i.status = 'pending' and i.due_date < current_date)
           or (p_status = i.status and p_status <> 'overdue')
        order by i.issued_at desc, i.id
        limit p_limit offset p_offset
      ) q), '[]'::jsonb)
  );
end;
$$;

create or replace function public.admin_list_notifications(p_status text default 'all', p_limit int default 30)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform _require_platform_admin();

  return coalesce((
    select jsonb_agg(r)
    from (
      select jsonb_build_object(
        'id', n.id, 'org_name', o.name, 'invoice_no', i.invoice_no, 'kind', n.kind, 'status', n.status,
        'attempts', n.attempts, 'last_error', n.last_error, 'created_at', n.created_at, 'sent_at', n.sent_at
      ) as r
      from platform_notifications n
      join organizations o on o.id = n.org_id
      join platform_invoices i on i.id = n.invoice_id
      where p_status = 'all' or n.status = p_status
      order by n.created_at desc
      limit p_limit
    ) q), '[]'::jsonb);
end;
$$;

create or replace function public.admin_list_actions(p_limit int default 30)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform _require_platform_admin();
  return coalesce((
    select jsonb_agg(to_jsonb(a) order by a.created_at desc)
    from (select actor_email, action, target, details, created_at
          from platform_admin_actions order by created_at desc limit p_limit) a), '[]'::jsonb);
end;
$$;

create or replace function public.admin_list_admins()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform _require_platform_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object('user_id', p.user_id, 'email', au.email, 'added_at', p.added_at) order by p.added_at)
    from platform_admins p join auth.users au on au.id = p.user_id), '[]'::jsonb);
end;
$$;

create or replace function public.admin_mark_invoice_paid(p_invoice_id uuid, p_reference text, p_note text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  inv platform_invoices%rowtype;
begin
  perform _require_platform_admin();
  select * into inv from platform_invoices where id = p_invoice_id for update;
  if not found then raise exception 'Invoice not found'; end if;
  if inv.status <> 'pending' then raise exception 'Only a pending invoice can be marked paid'; end if;

  update platform_invoices
     set status = 'paid', paid_at = now(),
         paid_receipt = 'MANUAL' || case when nullif(trim(p_reference), '') is null then '' else ': ' || trim(p_reference) end
   where id = inv.id;

  insert into platform_notifications (org_id, invoice_id, kind) values (inv.org_id, inv.id, 'paid')
    on conflict (invoice_id, kind) do nothing;
  perform _log_admin_action('mark_invoice_paid', inv.invoice_no, jsonb_build_object('reference', p_reference, 'note', p_note, 'amount', inv.amount));
end;
$$;

create or replace function public.admin_void_invoice(p_invoice_id uuid, p_note text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  inv platform_invoices%rowtype;
begin
  perform _require_platform_admin();
  select * into inv from platform_invoices where id = p_invoice_id for update;
  if not found then raise exception 'Invoice not found'; end if;
  if inv.status <> 'pending' then raise exception 'Only a pending invoice can be voided'; end if;

  update platform_invoices set status = 'void' where id = inv.id;
  perform _log_admin_action('void_invoice', inv.invoice_no, jsonb_build_object('note', p_note, 'amount', inv.amount));
end;
$$;

create or replace function public.admin_extend_due_date(p_invoice_id uuid, p_new_due date)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  inv platform_invoices%rowtype;
begin
  perform _require_platform_admin();
  select * into inv from platform_invoices where id = p_invoice_id for update;
  if not found then raise exception 'Invoice not found'; end if;
  if inv.status <> 'pending' then raise exception 'Only a pending invoice can be extended'; end if;

  update platform_invoices set due_date = p_new_due where id = inv.id;
  -- A new due date restarts the reminder sequence.
  delete from platform_notifications where invoice_id = inv.id and kind in ('due_soon', 'overdue', 'suspended');
  perform _log_admin_action('extend_due_date', inv.invoice_no, jsonb_build_object('from', inv.due_date, 'to', p_new_due));
end;
$$;

create or replace function public.admin_set_billing_exempt(p_org_id uuid, p_exempt boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
begin
  perform _require_platform_admin();
  update organizations set billing_exempt = p_exempt where id = p_org_id returning name into v_name;
  if v_name is null then raise exception 'Organisation not found'; end if;
  perform _log_admin_action('set_billing_exempt', v_name, jsonb_build_object('exempt', p_exempt));
end;
$$;

create or replace function public.admin_update_billing_settings(
  p_manager_rate numeric, p_owner_rate numeric, p_due_days int, p_suspend_after_days int, p_billing_starts_on date)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform _require_platform_admin();
  if p_manager_rate < 0 or p_owner_rate < 0 or p_due_days < 0 or p_suspend_after_days < 0 then
    raise exception 'Rates and day counts cannot be negative';
  end if;

  update platform_billing_settings
     set manager_rate_per_tenant = p_manager_rate, owner_rate_per_tenant = p_owner_rate,
         invoice_due_days = p_due_days, suspend_after_days = p_suspend_after_days,
         billing_starts_on = p_billing_starts_on, updated_at = now();
  perform _log_admin_action('update_billing_settings', 'platform',
    jsonb_build_object('manager_rate', p_manager_rate, 'owner_rate', p_owner_rate, 'due_days', p_due_days,
                       'suspend_after_days', p_suspend_after_days, 'billing_starts_on', p_billing_starts_on));
end;
$$;

create or replace function public.admin_generate_invoices(p_period_start date)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  perform _require_platform_admin();
  v_count := generate_platform_invoices(date_trunc('month', p_period_start)::date);
  perform platform_enqueue_notifications();
  perform _log_admin_action('generate_invoices', to_char(p_period_start, 'YYYY-MM'), jsonb_build_object('created', v_count));
  return v_count;
end;
$$;

create or replace function public.admin_retry_notification(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform _require_platform_admin();
  update platform_notifications set status = 'pending', attempts = 0, last_error = null where id = p_id;
  perform _log_admin_action('retry_notification', p_id::text);
end;
$$;

create or replace function public.admin_add_admin(p_email text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid;
begin
  perform _require_platform_admin();
  select id into v_uid from auth.users where lower(email) = lower(trim(p_email));
  if v_uid is null then raise exception 'No account with that email. They need to sign up first.'; end if;

  insert into platform_admins (user_id, added_by) values (v_uid, auth.uid()) on conflict do nothing;
  perform _log_admin_action('add_admin', lower(trim(p_email)));
end;
$$;

create or replace function public.admin_remove_admin(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text;
begin
  perform _require_platform_admin();
  if p_user_id = auth.uid() then raise exception 'You cannot remove yourself'; end if;
  select email into v_email from auth.users where id = p_user_id;
  delete from platform_admins where user_id = p_user_id;
  perform _log_admin_action('remove_admin', v_email);
end;
$$;

-- Initial admins: the MoCode Labs accounts.
insert into public.platform_admins (user_id)
select id from auth.users where email in ('awesamoffice@gmail.com', 'mocodelabs@gmail.com')
on conflict do nothing;

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
revoke execute on function public.trg_create_org_webhook_secret() from public, anon, authenticated;
revoke execute on function public.platform_enqueue_notifications() from public, anon, authenticated;
revoke execute on function public.platform_claim_notifications(int) from public, anon, authenticated;
revoke execute on function public.platform_mark_notification(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.platform_apply_mpesa_callback(text, jsonb) from public, anon, authenticated;
revoke execute on function public._require_platform_admin() from public, anon, authenticated;
revoke execute on function public._log_admin_action(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.platform_claim_notifications(int) to service_role;
grant execute on function public.platform_mark_notification(uuid, text, text) to service_role;
grant execute on function public.platform_apply_mpesa_callback(text, jsonb) to service_role;

revoke execute on function public.rotate_org_webhook_secret(uuid) from public, anon;
grant execute on function public.rotate_org_webhook_secret(uuid) to authenticated;

revoke execute on function public.is_platform_admin() from public, anon;
grant execute on function public.is_platform_admin() to authenticated;

do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname like 'admin\_%'
  loop
    execute format('revoke execute on function %s from public, anon', r.sig);
    execute format('grant execute on function %s to authenticated', r.sig);
  end loop;
end $$;

-- Queue the day's notifications at 03:00 UTC; the Next.js cron route sends them at 06:00 UTC.
select cron.schedule('keja-platform-notify-enqueue', '0 3 * * *', $$select public.platform_enqueue_notifications()$$);
