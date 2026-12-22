import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { digestWindow, runDigest } from '../server/lib/digest.js';
import { createApp } from '../server/app.js';
import { startTestServer, addUser } from './helpers.js';

function insertLead(db, { name = 'Test', team = 'sales', owner = null, created = new Date().toISOString(), key = null } = {}) {
  return Number(db.prepare('INSERT INTO leads (name, email, message, team, owner_id, created_at, submission_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(name, `${name.toLowerCase().replaceAll(' ','')}@example.com`, 'Hello', team, owner, created, key).lastInsertRowid);
}

async function withServer(fn, options) {
  const server = await startTestServer(options);
  try { await fn(server); } finally { await server.close(); server.db.close(); }
}

test('incident 1: IST midnight boundaries include late night leads on UTC servers', async () => {
  const { ymd, start, end } = digestWindow(new Date('2026-12-23T03:30:00.000Z'));
  assert.equal(ymd, '2026-12-22');
  assert.equal(start.toISOString(), '2026-12-21T18:30:00.000Z');
  assert.equal(end.toISOString(), '2026-12-22T18:30:00.000Z');
  const db = openDb(); migrate(db);
  try {
    insertLead(db, { name: 'Before', created: '2026-12-21T18:29:59.999Z' });
    insertLead(db, { name: 'At start', created: '2026-12-21T18:30:00.000Z' });
    insertLead(db, { name: 'Late night', created: '2026-12-22T18:29:59.999Z' });
    insertLead(db, { name: 'Next day', created: '2026-12-22T18:30:00.000Z' });
    const mails = [];
    const result = await runDigest(db, { send: async m => mails.push(m) }, new Date('2026-12-23T03:30:00Z'));
    assert.equal(result.count, 2);
    assert.deepEqual(result.leads.map(l => l.name), ['At start', 'Late night']);
    assert.match(mails[0].body, /Late night/);
  } finally { db.close(); }
});

test('incident 2: stats count is shared across app instances and uses IST day', async () => {
  const db = openDb(); migrate(db);
  const clock = () => new Date('2026-12-22T20:00:00Z');
  insertLead(db, { name: 'Yesterday', created: '2026-12-22T18:29:59.999Z' });
  insertLead(db, { name: 'Today', created: '2026-12-22T18:30:00.000Z' });
  const servers = await Promise.all([createApp({ db, clock }), createApp({ db, clock })].map(app =>
    new Promise(resolve => { const s = app.listen(0, () => resolve(s)); })));
  try {
    for (const s of servers) {
      const r = await fetch(`http://127.0.0.1:${s.address().port}/api/stats`);
      assert.equal((await r.json()).leadsToday, 1);
    }
  } finally {
    await Promise.all(servers.map(s => new Promise(resolve => s.close(resolve))));
    db.close();
  }
});

test('incident 3: lead listing returns owners and indexed note counts', async () => {
  await withServer(async ({ db, request }) => {
    addUser(db, { id: 1, role: 'admin', team: 'sales' });
    addUser(db, { id: 2, role: 'member', team: 'sales' });
    const id = insertLead(db, { owner: 2 });
    db.prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)').run(id, 2, 'Hello', 'Hello');
    const plan = db.prepare('EXPLAIN QUERY PLAN SELECT leads.*, users.name AS owner_name, (SELECT COUNT(*) FROM notes WHERE notes.lead_id = leads.id) AS notes_count FROM leads LEFT JOIN users ON users.id = leads.owner_id WHERE 1=1 ORDER BY leads.created_at DESC').all();
    assert.ok(plan.some(row => /idx_notes_lead_id/.test(row.detail)), JSON.stringify(plan));
    const res = await request('/api/leads', { userId: 1 });
    assert.equal(res.status, 200);
    assert.equal(res.body[0].owner_name, 'User 2');
    assert.equal(res.body[0].notes_count, 1);
  });
});

test('incident 4: manager cannot list, read or annotate other team leads', async () => {
  await withServer(async ({ db, request }) => {
    addUser(db, { id: 1, role: 'admin', team: 'sales' });
    addUser(db, { id: 2, role: 'manager', team: 'sales' });
    addUser(db, { id: 3, role: 'manager', team: 'accounts' });
    const salesId = insertLead(db, { name: 'Sales', team: 'sales' });
    const accountsId = insertLead(db, { name: 'Accounts', team: 'accounts' });
    const list = await request('/api/leads', { userId: 2 });
    assert.deepEqual(list.body.map(l => l.id), [salesId]);
    assert.equal((await request(`/api/leads/${accountsId}`, { userId: 2 })).status, 404);
    assert.equal((await request(`/api/leads/${accountsId}/notes`, { userId: 2, method: 'POST', body: { text: 'secret' } })).status, 404);
    assert.equal((await request(`/api/leads/${accountsId}`, { userId: 1 })).status, 200);
    assert.equal((await request(`/api/leads/${accountsId}`, { userId: 3 })).status, 200);
  });
});

test('incident 5: forward migration backfills legacy notes while keeping rich content', async () => {
  const db = openDb();
  try {
    migrate(db);
    addUser(db, { id: 1, role: 'admin', team: 'sales' });
    const lead = insertLead(db);
    db.prepare('INSERT INTO notes (lead_id, author_id, body) VALUES (?, ?, ?)').run(lead, 1, 'Legacy note');
    db.prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)').run(lead, 1, 'old body', 'Rich note');
    // Simulate existing notes from before migration 004 is first applied.
    db.exec("DELETE FROM schema_migrations WHERE name='004_notes_backfill.sql'");
    migrate(db);
    const notes = db.prepare('SELECT content FROM notes ORDER BY id').all();
    assert.deepEqual(notes.map(n => n.content), ['Legacy note', 'Rich note']);
  } finally { db.close(); }
});

test('incident 6: concurrent requests with same submission ID create one lead and mail', async () => {
  await withServer(async ({ db, request }) => {
    const body = { name: 'A', email: 'a@example.com', message: 'Hi', submission_id: 'same-key' };
    const [a,b] = await Promise.all([
      request('/api/leads', { method: 'POST', body }),
      request('/api/leads', { method: 'POST', body }),
    ]);
    assert.deepEqual([a.status,b.status].sort(), [200,201]);
    assert.equal(a.body.id, b.body.id);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  });
});
