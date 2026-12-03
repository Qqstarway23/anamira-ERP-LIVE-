// Anamira ERP: daily Telegram report (Supabase Edge Function).
//
// Reads the ai_reports views as the read-only role ai_reader, writes a short
// report, asks Claude for a one-line note, and sends it with a Telegram bot.
// The bot only sends; it never reads or answers messages.
//
// Called once a day by pg_cron (see supabase/ai-report-schedule.sql).
//   POST /functions/v1/daily-telegram-report            -> send
//   POST /functions/v1/daily-telegram-report?dry=1      -> return the text, send nothing
// Every call must carry the header  x-report-secret: <REPORT_SECRET>.
//
// Secrets (Edge Functions -> Secrets in the Supabase dashboard):
//   REPORT_SECRET        long random string, also stored in Vault for the cron job
//   TELEGRAM_BOT_TOKEN   the token BotFather gives when you create the bot
//   TELEGRAM_CHAT_IDS    who gets the report: chat IDs, comma separated
//                        (a person's ID, or a group's ID, which starts with -)
//   ANTHROPIC_API_KEY    optional; without it the AI note is left out
// SUPABASE_DB_URL is provided by Supabase automatically.

import postgres from 'npm:postgres@3.4.5';
import Anthropic from 'npm:@anthropic-ai/sdk@1.16.0';
import { aiPrompt, buildLines, type Facts, formatReport } from './report.ts';

const env = (k: string, d = '') => Deno.env.get(k) ?? d;

function sameSecret(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function readFacts(dbUrl: string): Promise<Facts> {
  const sql = postgres(dbUrl, { prepare: false, max: 1 });
  try {
    return await sql.begin('read only', async (tx) => {
      // From here on this connection can only read the seven ai_reports views.
      await tx`set local role ai_reader`;
      await tx`set local statement_timeout = '15s'`;
      const [{ today, yesterday }] = await tx`
        select (now() at time zone 'Asia/Dubai')::date::text as today,
               ((now() at time zone 'Asia/Dubai')::date - 1)::text as yesterday`;
      const fleet = await tx`select plate, make, model, status, insurance_days_left, registration_days_left from ai_reports.fleet_status`;
      const open_rentals = await tx`select ref, customer, car, status, overdue, days_overdue, balance,
                                           (end_at at time zone 'Asia/Dubai')::text as end_at
                                      from ai_reports.open_rentals order by end_at`;
      const returned_unsettled = await tx`select ref, customer, balance, deposit_held from ai_reports.returned_unsettled`;
      const cash_yesterday = await tx`select kind, method, count, amount_aed from ai_reports.daily_cash where day = ${yesterday}::date`;
      const [{ cash_7d, cash_prev_7d }] = await tx`
        select coalesce(sum(amount_aed) filter (where day >  ${today}::date - 8), 0) as cash_7d,
               coalesce(sum(amount_aed) filter (where day <= ${today}::date - 8 and day > ${today}::date - 15), 0) as cash_prev_7d
          from ai_reports.daily_cash where kind = 'payment' and day < ${today}::date`;
      const open_fines = await tx`select kind, status, count, amount_aed from ai_reports.open_fines`;
      const open_invoices = await tx`select past_due, total from ai_reports.open_invoices`;
      const open_maintenance = await tx`select plate, car, days_open from ai_reports.open_maintenance`;
      return {
        date: today, fleet, open_rentals, returned_unsettled, cash_yesterday, cash_7d, cash_prev_7d,
        open_fines, open_invoices, open_maintenance,
      } as unknown as Facts;
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function aiNote(prompt: string): Promise<string> {
  if (!env('ANTHROPIC_API_KEY')) return 'not set up yet.';
  try {
    const client = new Anthropic({ timeout: 60_000 });
    const response = await client.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 2000,
      output_config: { effort: 'low' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages: [{ role: 'user', content: prompt }],
    });
    if (response.stop_reason === 'refusal') return 'AI note unavailable today.';
    const text = response.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(' ');
    return text.trim() || 'AI note unavailable today.';
  } catch (e) {
    console.error('AI note failed:', e instanceof Error ? e.message : e);
    return 'AI note unavailable today.';
  }
}

async function sendTelegram(chatId: string, text: string): Promise<{ chat: string; ok: boolean; detail: string }> {
  const base = env('TELEGRAM_API_BASE', 'https://api.telegram.org');
  const res = await fetch(`${base}/bot${env('TELEGRAM_BOT_TOKEN')}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
  });
  const body = await res.text();
  // Keep only Telegram's error text; the token is in the URL and is never logged.
  return { chat: chatId.slice(0, 3) + '…' + chatId.slice(-2), ok: res.ok, detail: res.ok ? 'sent' : body.slice(0, 300) };
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Use POST', { status: 405 });
  if (!sameSecret(req.headers.get('x-report-secret') ?? '', env('REPORT_SECRET'))) {
    return new Response('Unauthorized', { status: 401 });
  }
  const dry = new URL(req.url).searchParams.get('dry') === '1';
  try {
    const facts = await readFacts(env('SUPABASE_DB_URL'));
    const lines = buildLines(facts);
    const note = await aiNote(aiPrompt(facts, lines));
    const text = formatReport(facts, lines, note);
    if (dry) return Response.json({ dry: true, text });

    const chats = env('TELEGRAM_CHAT_IDS').split(',').map((s) => s.trim()).filter((s) => /^-?\d+$/.test(s));
    if (!chats.length || !env('TELEGRAM_BOT_TOKEN')) {
      return Response.json({ error: 'Telegram secrets missing', text }, { status: 500 });
    }
    const results = [];
    for (const chat of chats) results.push(await sendTelegram(chat, text));
    const ok = results.every((r) => r.ok);
    console.log('daily report', ok ? 'sent' : 'failed', JSON.stringify(results));
    return Response.json({ ok, results }, { status: ok ? 200 : 502 });
  } catch (e) {
    console.error('daily report failed:', e instanceof Error ? e.message : e);
    return Response.json({ error: 'report failed' }, { status: 500 });
  }
});
