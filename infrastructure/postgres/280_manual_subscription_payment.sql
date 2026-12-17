BEGIN;

-- A record of a payment already verified by the server operator outside CoreBiz.
-- Only the schema owner can call this function. Tenant roles retain their
-- existing billing permissions and cannot record an external payment.
CREATE UNIQUE INDEX billing_event_manual_payment_ref_uq
  ON billing_event (provider_reference)
  WHERE provider = 'MANUAL' AND event_type = 'payment_confirmed';

CREATE FUNCTION corebiz_record_manual_subscription_payment(
  p_tenant_id uuid, p_plan_code text, p_reference text, p_amount_minor bigint,
  p_actor text, p_reason text
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_subscription public.tenant_subscription%ROWTYPE;
  v_plan public.billing_plan%ROWTYPE;
  v_event public.billing_event%ROWTYPE;
  v_tenant_status text;
  v_period_end timestamptz;
BEGIN
  IF p_tenant_id IS NULL OR p_plan_code IS NULL OR
     p_reference IS NULL OR p_reference !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{4,119}$' OR
     p_amount_minor IS NULL OR p_amount_minor <= 0 OR
     p_actor IS NULL OR length(btrim(p_actor)) NOT BETWEEN 1 AND 120 OR
     p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 5 AND 800 THEN
    RAISE EXCEPTION 'MANUAL_PAYMENT_INVALID_INPUT' USING ERRCODE = '22023';
  END IF;

  -- Serialize retries even if an operator accidentally targets another company.
  PERFORM pg_advisory_xact_lock(hashtextextended('corebiz.manual-payment:' || p_reference, 0));
  SELECT * INTO v_event FROM public.billing_event
  WHERE provider = 'MANUAL' AND event_type = 'payment_confirmed'
    AND provider_reference = p_reference;
  IF FOUND THEN
    IF v_event.tenant_id IS DISTINCT FROM p_tenant_id OR
       v_event.amount_minor IS DISTINCT FROM p_amount_minor OR
       v_event.payload->>'planCode' IS DISTINCT FROM p_plan_code THEN
      RAISE EXCEPTION 'MANUAL_PAYMENT_REFERENCE_ALREADY_USED' USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object('recorded', false, 'eventId', v_event.id,
                              'periodEnd', v_event.payload->'periodEnd');
  END IF;

  SELECT * INTO v_plan FROM public.billing_plan
  WHERE code = p_plan_code AND status = 'ACTIVE' AND currency = 'RUB'
    AND CASE WHEN billing_mode = 'PER_SEAT' THEN seat_price_minor > 0
             ELSE monthly_price_minor > 0 END
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MANUAL_PAYMENT_PAID_PLAN_NOT_FOUND' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_subscription FROM public.tenant_subscription
  WHERE tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MANUAL_PAYMENT_SUBSCRIPTION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  SELECT status INTO v_tenant_status FROM public.tenant WHERE id = p_tenant_id FOR UPDATE;
  IF v_tenant_status IN ('SUSPENDED', 'CANCELLED') OR v_subscription.status = 'CANCELLED' THEN
    RAISE EXCEPTION 'MANUAL_PAYMENT_COMPANY_UNAVAILABLE' USING ERRCODE = '23514';
  END IF;

  v_period_end := greatest(v_subscription.current_period_end, now()) + interval '1 month';
  UPDATE public.tenant_subscription
  SET plan_id = v_plan.id, status = 'ACTIVE', provider = 'MANUAL',
      provider_reference = p_reference, last_payment_at = now(),
      last_payment_minor = p_amount_minor, current_period_start = now(),
      current_period_end = v_period_end, grace_until = NULL,
      cancel_at_period_end = false, updated_at = now()
  WHERE tenant_id = p_tenant_id;

  UPDATE public.tenant SET status = 'ACTIVE', updated_at = now()
  WHERE id = p_tenant_id AND status IS DISTINCT FROM 'ACTIVE';

  INSERT INTO public.billing_event (
    tenant_id, event_type, subscription_status, amount_minor, currency, provider,
    provider_reference, idempotency_key, payload
  ) VALUES (
    p_tenant_id, 'payment_confirmed', 'ACTIVE', p_amount_minor, v_plan.currency,
    'MANUAL', p_reference, 'manual:' || p_reference,
    jsonb_build_object('planId', v_plan.id, 'planCode', v_plan.code,
                       'recordedBy', btrim(p_actor), 'reason', btrim(p_reason),
                       'previousStatus', v_subscription.status,
                       'previousPeriodEnd', v_subscription.current_period_end,
                       'periodEnd', v_period_end)
  ) RETURNING id INTO v_event.id;

  RETURN jsonb_build_object('recorded', true, 'eventId', v_event.id,
                            'periodEnd', v_period_end);
END;
$$;

REVOKE ALL ON FUNCTION corebiz_record_manual_subscription_payment(uuid,text,text,bigint,text,text)
  FROM PUBLIC;

COMMIT;
