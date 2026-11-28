-- Supabase enables pg_safeupdate for API sessions, which rejects an UPDATE with no WHERE clause
-- ("UPDATE requires a WHERE clause"). admin_update_billing_settings updated the single settings row
-- without one, so saving rates from the admin page failed. Target the singleton row explicitly.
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
         billing_starts_on = p_billing_starts_on, updated_at = now()
   where id;
  perform _log_admin_action('update_billing_settings', 'platform',
    jsonb_build_object('manager_rate', p_manager_rate, 'owner_rate', p_owner_rate, 'due_days', p_due_days,
                       'suspend_after_days', p_suspend_after_days, 'billing_starts_on', p_billing_starts_on));
end;
$$;

revoke execute on function public.admin_update_billing_settings(numeric, numeric, int, int, date) from public, anon;
grant execute on function public.admin_update_billing_settings(numeric, numeric, int, int, date) to authenticated;
