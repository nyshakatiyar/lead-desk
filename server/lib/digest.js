const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SALES_HEAD = 'sales-head@leaddesk.example';

// UTC half-open interval covering yesterday's calendar day in India.
export function digestWindow(now = new Date()) {
  const today = new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
  const todayStartUtc = Date.parse(`${today}T00:00:00.000Z`) - IST_OFFSET_MS;
  const start = new Date(todayStartUtc - DAY_MS);
  const end = new Date(todayStartUtc);
  const ymd = new Date(start.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
  return { ymd, start, end };
}

export async function runDigest(db, mailer, now = new Date()) {
  const { ymd, start, end } = digestWindow(now);
  const leads = db
    .prepare('SELECT id, name, email, team, created_at FROM leads WHERE created_at >= ? AND created_at < ? ORDER BY created_at')
    .all(start.toISOString(), end.toISOString());
  const lines = leads.map((l) => `- ${l.name} (${l.email}), ${l.team}`);
  const body = leads.length ? `${leads.length} new leads on ${ymd}:\n${lines.join('\n')}` : `No new leads on ${ymd}.`;
  await mailer.send({ to: SALES_HEAD, subject: `Lead summary for ${ymd}`, body });
  return { date: ymd, count: leads.length, leads };
}
