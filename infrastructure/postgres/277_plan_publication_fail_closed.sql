BEGIN;

-- Future plans are private-by-default. An operator must explicitly publish a
-- plan before self-service customers can see or buy it.
ALTER TABLE billing_plan
  ALTER COLUMN publicly_available SET DEFAULT false;

UPDATE billing_plan
SET publicly_available=(code='START')
WHERE status='ACTIVE';

COMMIT;
