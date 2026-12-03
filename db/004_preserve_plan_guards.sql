-- Repair databases where a restart reran the baseline over the hardened guards.
CREATE OR REPLACE FUNCTION protect_plan_members() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP='DELETE' AND current_setting('steady.allow_erasure',true)='on' THEN RETURN OLD; END IF;
  IF EXISTS(SELECT 1 FROM daily_plans WHERE id IN (NEW.plan_id,OLD.plan_id) AND frozen_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Frozen plan is immutable' USING ERRCODE='23000'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
CREATE OR REPLACE FUNCTION protect_plan() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP='DELETE' AND current_setting('steady.allow_erasure',true)='on' THEN RETURN OLD; END IF;
  IF OLD.frozen_at IS NOT NULL THEN RAISE EXCEPTION 'Frozen plan is immutable' USING ERRCODE='23000'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
