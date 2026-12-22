-- Migration 003 was already applied in production and must not be edited.
-- Repair legacy notes while preserving content written after migration 003.
UPDATE notes SET content = body WHERE content IS NULL;
