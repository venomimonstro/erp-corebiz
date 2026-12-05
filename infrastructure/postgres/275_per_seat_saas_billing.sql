BEGIN;

ALTER TABLE billing_plan
  ADD COLUMN billing_mode text NOT NULL DEFAULT 'FIXED'
    CHECK(billing_mode IN ('FIXED','PER_SEAT')),
  ADD COLUMN seat_price_minor bigint
    CHECK(seat_price_minor IS NULL OR seat_price_minor>0),
  ADD COLUMN min_seats integer NOT NULL DEFAULT 1
    CHECK(min_seats BETWEEN 1 AND 100000);

ALTER TABLE commerce_payment_intent
  ADD COLUMN seat_count integer
    CHECK(seat_count IS NULL OR seat_count BETWEEN 1 AND 100000),
  ADD COLUMN unit_price_minor bigint
    CHECK(unit_price_minor IS NULL OR unit_price_minor>0);

ALTER TABLE commerce_payment_intent
  ADD CONSTRAINT commerce_saas_seat_snapshot_chk CHECK(
    purpose<>'SAAS'
    OR (
      (seat_count IS NULL AND unit_price_minor IS NULL)
      OR (seat_count IS NOT NULL AND unit_price_minor IS NOT NULL)
    )
  );

-- The launch tariff follows the commercial per-user model. Existing successful
-- payment intents retain their historical amount; only new START checkouts use
-- the per-seat calculation.
UPDATE billing_plan
SET billing_mode='PER_SEAT',
    seat_price_minor=15000,
    monthly_price_minor=15000,
    min_seats=1,
    name='CoreBiz'
WHERE code='START';

-- Per-seat billing must not impose the historical five-user ceiling.
DELETE FROM plan_entitlement e
USING billing_plan p
WHERE e.plan_id=p.id
  AND p.code='START'
  AND e.entitlement_key='max_users';

COMMIT;
