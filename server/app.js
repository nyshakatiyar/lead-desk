import express from 'express';
import { createMailer } from './lib/mailer.js';
import { leadScope } from './lib/access.js';
import { runDigest } from './lib/digest.js';

const TEAMS = ['sales', 'accounts'];
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function istDay(now) {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function isSubmissionConflict(error) {
  return /UNIQUE constraint failed: leads\.submission_id/.test(error?.message ?? '');
}

export function createApp({ db, mailer = createMailer(db), clock = () => new Date() } = {}) {
  const app = express();
  app.use(express.json());

  function currentUser(req) {
    const id = Number(req.get('x-user-id'));
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    return db.prepare('SELECT * FROM users WHERE id = ?').get(id) ?? null;
  }

  function requireUser(req, res, next) {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: 'Not signed in' });
    req.user = user;
    next();
  }

  function visibleLead(id, user) {
    const scope = leadScope(user);
    return db.prepare(`SELECT leads.* FROM leads WHERE leads.id = ? AND ${scope.where}`)
      .get(id, ...scope.params);
  }

  app.get('/api/health', (req, res) => res.json({ ok: true }));

  app.get('/api/users', (req, res) => {
    res.json(db.prepare('SELECT id, name, role, team FROM users ORDER BY id').all());
  });

  app.post('/api/leads', async (req, res) => {
    const { name, email, phone, message, team, submission_id } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim() || typeof email !== 'string' ||
        !email.includes('@') || typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'Name, a valid email and a message are required' });
    }
    if (submission_id != null && (typeof submission_id !== 'string' || !submission_id.trim())) {
      return res.status(400).json({ error: 'Invalid submission ID' });
    }
    const leadTeam = TEAMS.includes(team) ? team : 'sales';
    const key = submission_id ?? null;
    let result;
    try {
      // Unique submission index atomically prevents duplicate sends across instances.
      result = db.prepare(
        'INSERT INTO leads (name, email, phone, message, team, submission_id) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(name.trim(), email.trim(), phone ?? null, message.trim(), leadTeam, key);
    } catch (error) {
      if (!key || !isSubmissionConflict(error)) throw error;
      const existing = db.prepare('SELECT id FROM leads WHERE submission_id = ?').get(key);
      if (!existing) throw error;
      return res.status(200).json({ id: Number(existing.id), duplicate: true });
    }
    const id = Number(result.lastInsertRowid);
    try {
      await mailer.send({
        to: email.trim(),
        subject: 'Thanks for your enquiry',
        body: `Hi ${name.trim()}, thanks for getting in touch. Our ${leadTeam} team will reply shortly.`,
      });
    } catch (error) {
      // The submitted lead stays recorded. Retrying with the same key won't
      // create duplicates. Durable provider retries are out of scope.
      return res.status(503).json({ id, error: 'Enquiry recorded, but confirmation could not be sent' });
    }
    res.status(201).json({ id });
  });

  app.get('/api/stats', (req, res) => {
    const today = istDay(clock());
    const start = Date.parse(`${today}T00:00:00.000Z`) - IST_OFFSET_MS;
    const end = start + 24 * 60 * 60 * 1000;
    const { count } = db.prepare(
      'SELECT COUNT(*) AS count FROM leads WHERE created_at >= ? AND created_at < ?'
    ).get(new Date(start).toISOString(), new Date(end).toISOString());
    res.json({ leadsToday: count });
  });

  app.get('/api/leads', requireUser, (req, res) => {
    const scope = leadScope(req.user);
    // A single query with a join and indexed correlated count replaces
    // the original 1 + 2*N database network round trips.
    const rows = db.prepare(`
      SELECT leads.*, users.name AS owner_name,
        (SELECT COUNT(*) FROM notes WHERE notes.lead_id = leads.id) AS notes_count
      FROM leads LEFT JOIN users ON users.id = leads.owner_id
      WHERE ${scope.where}
      ORDER BY leads.created_at DESC
    `).all(...scope.params);
    res.json(rows);
  });

  app.get('/api/leads/:id', requireUser, (req, res) => {
    const lead = visibleLead(Number(req.params.id), req.user);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    const notes = db.prepare(`
      SELECT notes.id, COALESCE(notes.content, notes.body) AS text,
        notes.created_at, users.name AS author
      FROM notes JOIN users ON users.id = notes.author_id
      WHERE notes.lead_id = ? ORDER BY notes.created_at
    `).all(lead.id);
    res.json({ ...lead, notes });
  });

  app.post('/api/leads/:id/notes', requireUser, (req, res) => {
    const text = req.body?.text?.trim();
    if (!text) return res.status(400).json({ error: 'Note text is required' });
    const lead = visibleLead(Number(req.params.id), req.user);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    const result = db.prepare(
      'INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)'
    ).run(lead.id, req.user.id, text, text);
    res.status(201).json({ id: Number(result.lastInsertRowid) });
  });

  // Called by scheduler every morning at 9:00 AM IST.
  app.post('/api/internal/digest', async (req, res) => {
    res.json(await runDigest(db, mailer, clock()));
  });

  return app;
}
