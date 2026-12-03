ALTER TABLE user_preferences
  ADD COLUMN IF NOT EXISTS banned_domains text[] NOT NULL DEFAULT '{}';

ALTER TABLE user_preferences
  DROP CONSTRAINT IF EXISTS user_preferences_banned_domains_limit;

ALTER TABLE user_preferences
  ADD CONSTRAINT user_preferences_banned_domains_limit
  CHECK (cardinality(banned_domains) <= 100);
