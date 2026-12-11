-- Supabase security advisor fixes (2026-12-11).
-- 1) api_rate_hit is SECURITY DEFINER and was executable by anon/authenticated
--    through /rest/v1/rpc, so anyone holding the public publishable key could
--    bump or pre-fill rate-limit counters. Only the Edge Function (service
--    role) calls it.
revoke execute on function public.api_rate_hit(text, integer, integer) from public, anon, authenticated;
-- 2) Pin search_path on the payroll unlock function.
alter function public.unlock_payroll_commit(text) set search_path = public;
