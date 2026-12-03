-- =====================================================================
-- Anamira ERP: turn ON the daily WhatsApp report (8:00 AM Dubai time)
-- =====================================================================
-- Run this LAST, only after:
--   1. migrations/20261203000002_ai_reports.sql has been run,
--   2. the Edge Function "daily-whatsapp-report" is deployed with
--      "Enforce JWT verification" OFF and all its secrets set,
--   3. a test send (see supabase/README.md) reached your WhatsApp.
-- Needs the pg_cron and pg_net extensions (Database -> Extensions).
--
-- Replace PASTE-THE-SAME-REPORT_SECRET with the value you saved as the
-- function secret REPORT_SECRET. It is stored encrypted in Supabase Vault.

select vault.create_secret('https://yloxwfmgaiyednlepvvv.supabase.co', 'anamira_project_url');
select vault.create_secret('PASTE-THE-SAME-REPORT_SECRET', 'anamira_report_secret');

-- 04:00 UTC = 08:00 Dubai (no daylight saving in the UAE).
select cron.schedule('anamira-daily-whatsapp', '0 4 * * *', $job$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'anamira_project_url')
               || '/functions/v1/daily-whatsapp-report',
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'x-report-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'anamira_report_secret')),
    body    := '{}'::jsonb,
    timeout_milliseconds := 60000);
$job$);

-- Check it:      select jobname, schedule, active from cron.job;
-- Last runs:     select status, return_message, start_time from cron.job_run_details order by start_time desc limit 5;
-- Pause:         select cron.alter_job((select jobid from cron.job where jobname = 'anamira-daily-whatsapp'), active := false);
-- Stop for good: select cron.unschedule('anamira-daily-whatsapp');
