ALTER TABLE tasks ADD COLUMN required_domains text[] NOT NULL DEFAULT '{}';
ALTER TABLE tasks ADD CONSTRAINT tasks_domain_goal CHECK (
  cardinality(required_domains) <= 20 AND
  (cardinality(required_domains) = 0 OR estimated_minutes IS NOT NULL)
);
ALTER TABLE focus_sessions ADD COLUMN required_domains text[] NOT NULL DEFAULT '{}';
-- Merged, non-overlapping UTC millisecond ranges make delayed and repeated
-- uploads idempotent, including retries after a cross-database partial failure.
ALTER TABLE focus_sessions ADD COLUMN verified_ranges jsonb NOT NULL DEFAULT '[]';
ALTER TABLE focus_sessions ADD COLUMN verified_seconds double precision NOT NULL DEFAULT 0
  CHECK (verified_seconds >= 0);
