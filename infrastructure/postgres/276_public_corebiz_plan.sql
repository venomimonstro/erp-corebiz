BEGIN;

ALTER TABLE billing_plan
  ADD COLUMN publicly_available boolean NOT NULL DEFAULT true;

-- CoreBiz is the public launch offer: business objects are not artificially
-- capped by branch/warehouse/resource counts. Infrastructure-heavy storage
-- quota remains separate because it has a direct operating cost.
UPDATE plan_entitlement e
SET entitlement_value=to_jsonb(ARRAY['*']::text[])
FROM billing_plan p
WHERE e.plan_id=p.id
  AND p.code='START'
  AND e.entitlement_key='modules';

DELETE FROM plan_entitlement e
USING billing_plan p
WHERE e.plan_id=p.id
  AND p.code='START'
  AND e.entitlement_key IN (
    'max_users','max_branches','max_warehouses','max_service_resources'
  );

-- Keep historical plans valid for tenants already subscribed to them, but do
-- not offer them to new customers while the product uses simple per-seat SaaS
-- pricing.
UPDATE billing_plan
SET publicly_available=(code='START')
WHERE code IN ('START','BUSINESS','COMMERCE','OPERATIONS','ENTERPRISE');

COMMIT;
