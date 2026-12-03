-- =====================================================================
-- Anamira ERP: turn ON the daily Telegram report (8:00 AM Dubai time)
-- =====================================================================
-- Run this LAST, only after:
--   1. migrations/20261203000002_ai_reports.sql has been run,
--   2. the Edge Function "daily-telegram-report" is deployed with
--      "Enforce JWT verification" OFF and all its secrets set,
--   3. the test send in Step A below reached your Telegram.
-- Run the two vault lines first, then Step A, then Step B.
-- Needs the pg_cron and pg_net extensions (Database -> Extensions).
--
-- Replace PASTE-THE-SAME-REPORT_SECRET with the value you saved as the
-- function secret REPORT_SECRET. It is stored encrypted in Supabase Vault.

select vault.create_secret('https://yloxwfmgaiyednlepvvv.supabase.co', 'anamira_project_url');
select vault.create_secret('PASTE-THE-SAME-REPORT_SECRET', 'anamira_report_secret');

-- ---- Step A: one test send right now (run alone, then check your Telegram) ----
-- select net.http_post(
--   url     := (select decrypted_secret from vault.decrypted_secrets where name = 'anamira_project_url')
--              || '/functions/v1/daily-telegram-report',
--   headers := jsonb_build_object('Content-Type', 'application/json',
--                'x-report-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'anamira_report_secret')),
--   body    := '{}'::jsonb, timeout_milliseconds := 60000);
-- A few seconds later, the answer:  select status_code, content from net._http_response order by created desc limit 1;

-- ---- Step B: the daily schedule ----
-- 04:00 UTC = 08:00 Dubai (no daylight saving in the UAE).
select cron.schedule('anamira-daily-telegram', '0 4 * * *', $job$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'anamira_project_url')
               || '/functions/v1/daily-telegram-report',
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'x-report-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'anamira_report_secret')),
    body    := '{}'::jsonb,
    timeout_milliseconds := 60000);
$job$);

-- Check it:      select jobname, schedule, active from cron.job;
-- Last runs:     select status, return_message, start_time from cron.job_run_details order by start_time desc limit 5;
-- Pause:         select cron.alter_job((select jobid from cron.job where jobname = 'anamira-daily-telegram'), active := false);
-- Stop for good: select cron.unschedule('anamira-daily-telegram');
