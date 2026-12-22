CREATE INDEX IF NOT EXISTS idx_leads_team_created ON leads(team, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_leads_team_owner_created ON leads(team, owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notes_lead_id ON notes(lead_id);
