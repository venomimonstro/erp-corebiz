import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import type { TenantContext } from "@corebiz/contracts";
import { DatabaseService } from "../../../infrastructure/database/database.service";

export type EffectiveBillingState = "ACTIVE" | "GRACE" | "READ_ONLY";

@Injectable()
export class BillingService {
  constructor(private readonly database: DatabaseService) {}

  async plans(context:TenantContext): Promise<Array<{
    id: string;
    code: string;
    name: string;
    monthlyPriceMinor: string;
    currency: string;
    pricingMode: "FIXED" | "PER_SEAT";
    seatPriceMinor: string | null;
    minSeats: number;
    activeSeats: number;
    billedSeats: number | null;
    checkoutAmountMinor: string;
    entitlements: Record<string, unknown>;
  }>> {
    return this.database.withTenantTransaction(context,async client=>{
      const plans = await client.query<{
        id: string;
        code: string;
        name: string;
        monthly_price_minor: string;
        currency: string;
        billing_mode:"FIXED"|"PER_SEAT";
        seat_price_minor:string|null;
        min_seats:number;
      }>(
        `SELECT id,code,name,monthly_price_minor::text,currency,
                billing_mode,seat_price_minor::text,min_seats
         FROM billing_plan
         WHERE status='ACTIVE'
           AND (
             publicly_available=true
             OR id=(
               SELECT plan_id FROM tenant_subscription
               WHERE tenant_id=$1
             )
           )
         ORDER BY publicly_available DESC,sort_order,monthly_price_minor`,
        [context.tenantId]
      );

      const seatResult=await client.query<{count:number}>(
        `SELECT count(*)::integer AS count
         FROM tenant_membership
         WHERE tenant_id=$1 AND status='ACTIVE'`,
        [context.tenantId]
      );
      const activeSeats=Math.max(1,Number(seatResult.rows[0]?.count??0));
      const result=[];

      for(const plan of plans.rows){
        const entitlements=await client.query<{
          entitlement_key:string;entitlement_value:unknown;
        }>(
          `SELECT entitlement_key,entitlement_value
           FROM plan_entitlement
           WHERE plan_id=$1
           ORDER BY entitlement_key`,
          [plan.id]
        );
        const billedSeats=plan.billing_mode==="PER_SEAT"
          ?Math.max(activeSeats,plan.min_seats)
          :null;
        const unit=plan.billing_mode==="PER_SEAT"
          ?BigInt(plan.seat_price_minor??"0")
          :null;
        const checkout=plan.billing_mode==="PER_SEAT"
          ?unit!*BigInt(billedSeats!)
          :BigInt(plan.monthly_price_minor);

        result.push({
          id:plan.id,
          code:plan.code,
          name:plan.name,
          monthlyPriceMinor:plan.monthly_price_minor,
          currency:plan.currency,
          pricingMode:plan.billing_mode,
          seatPriceMinor:plan.seat_price_minor,
          minSeats:plan.min_seats,
          activeSeats,
          billedSeats,
          checkoutAmountMinor:checkout.toString(),
          entitlements:Object.fromEntries(
            entitlements.rows.map(row=>[
              row.entitlement_key,row.entitlement_value
            ])
          )
        });
      }
      return result;
    });
  }

  async current(context: TenantContext): Promise<{
    state: EffectiveBillingState;
    onlineCheckoutEnabled: boolean;
    subscription: {
      planId: string;
      planCode: string;
      planName: string;
      status: string;
      currentPeriodStart: string;
      currentPeriodEnd: string;
      graceUntil: string | null;
      cancelAtPeriodEnd: boolean;
    };
    entitlements: Record<string, unknown>;
    usage: Record<string, {
      used: number;
      limit: number | null;
      remaining: number | null;
      percent: number | null;
    }>;
  }> {
    const state = await this.evaluate(context);

    return this.database.withTenantTransaction(context, async (client) => {
      const result = await client.query<{
        plan_id: string;
        plan_code: string;
        plan_name: string;
        status: string;
        current_period_start: Date;
        current_period_end: Date;
        grace_until: Date | null;
        cancel_at_period_end: boolean;
      }>(
        `SELECT
           s.plan_id,
           p.code AS plan_code,
           p.name AS plan_name,
           s.status,
           s.current_period_start,
           s.current_period_end,
           s.grace_until,
           s.cancel_at_period_end
         FROM tenant_subscription s
         JOIN billing_plan p ON p.id = s.plan_id
         WHERE s.tenant_id = $1`,
        [context.tenantId]
      );

      const row = result.rows[0];
      if (!row) throw new NotFoundException("Подписка не найдена");

      const entitlements = await client.query<{
        entitlement_key: string;
        entitlement_value: unknown;
      }>(
        `SELECT entitlement_key, entitlement_value
         FROM plan_entitlement
         WHERE plan_id = $1`,
        [row.plan_id]
      );

      const entitlementMap=Object.fromEntries(
        entitlements.rows.map((item) => [
          item.entitlement_key,
          item.entitlement_value
        ])
      );
      const usage=await this.usageSnapshot(
        client,context.tenantId,entitlementMap
      );

      return {
        state,
        onlineCheckoutEnabled: process.env.COREBIZ_SAAS_BILLING_ENABLED === "true",
        subscription: {
          planId: row.plan_id,
          planCode: row.plan_code,
          planName: row.plan_name,
          status: row.status,
          currentPeriodStart: row.current_period_start.toISOString(),
          currentPeriodEnd: row.current_period_end.toISOString(),
          graceUntil: row.grace_until?.toISOString() ?? null,
          cancelAtPeriodEnd: row.cancel_at_period_end
        },
        entitlements: entitlementMap,
        usage
      };
    });
  }

  async evaluate(context: TenantContext): Promise<EffectiveBillingState> {
    return this.database.withTenantTransaction(context, async (client) => {
      const result = await client.query<{
        status: string;
        current_period_end: Date;
        grace_until: Date | null;
      }>(
        `SELECT status, current_period_end, grace_until
         FROM tenant_subscription
         WHERE tenant_id = $1
         FOR UPDATE`,
        [context.tenantId]
      );

      const row = result.rows[0];
      // A missing subscription must never grant commercial write access.
      // New tenants receive a trial through the database bootstrap trigger;
      // if that mechanism fails, fail closed instead of silently becoming ACTIVE.
      if (!row) {
        return "READ_ONLY";
      }

      const now = new Date();
      let state: EffectiveBillingState;
      let subscriptionStatus = row.status;

      if (
        ["TRIAL", "ACTIVE"].includes(row.status) &&
        row.current_period_end.getTime() > now.getTime()
      ) {
        state = "ACTIVE";
      } else if (
        row.status !== "CANCELLED" &&
        row.grace_until &&
        row.grace_until.getTime() > now.getTime()
      ) {
        state = "GRACE";
        subscriptionStatus = "GRACE";
      } else {
        state = "READ_ONLY";
        subscriptionStatus = "READ_ONLY";
      }

      await client.query(
        `UPDATE tenant_subscription
         SET status = $2,
             updated_at = now()
         WHERE tenant_id = $1
           AND status IS DISTINCT FROM $2`,
        [context.tenantId, subscriptionStatus]
      );

      const tenantStatus =
        state === "ACTIVE" ? "ACTIVE" : state === "GRACE" ? "GRACE" : "READ_ONLY";

      await client.query(
        `UPDATE tenant
         SET status = $2,
             updated_at = now()
         WHERE id = $1
           AND status IS DISTINCT FROM $2
           AND status NOT IN ('SUSPENDED','CANCELLED')`,
        [context.tenantId, tenantStatus]
      );

      return state;
    });
  }

  async selectPlan(
    context: TenantContext,
    planCode: string
  ): Promise<{ selected: true; planCode: string }> {
    if (typeof planCode !== "string" ||
        planCode.length < 1 || planCode.length > 80 ||
        !/^[A-Z0-9_-]+$/i.test(planCode.trim())) {
      throw new BadRequestException("Некорректный тариф");
    }
    const code = planCode.trim().toUpperCase();

    return this.database.withTenantTransaction(context, async (client) => {
      const plan = await client.query<{
        id: string; code: string; monthly_price_minor: string;
      }>(
        `SELECT id, code, monthly_price_minor::text
         FROM billing_plan
         WHERE code = $1
           AND status = 'ACTIVE'
           AND publicly_available = true`,
        [code]
      );

      const row = plan.rows[0];
      if (!row) throw new BadRequestException("Тариф не найден");

      const targetEntitlements=await client.query<{
        entitlement_key:string;
        entitlement_value:unknown;
      }>(
        `SELECT entitlement_key,entitlement_value
         FROM plan_entitlement
         WHERE plan_id=$1`,
        [row.id]
      );
      const targetMap=Object.fromEntries(
        targetEntitlements.rows.map(item=>[
          item.entitlement_key,item.entitlement_value
        ])
      );
      const usage=await this.usageSnapshot(
        client,context.tenantId,targetMap
      );
      const exceeded=Object.entries(usage).filter(
        ([,value])=>value.limit!==null&&value.used>value.limit
      );
      if(exceeded.length){
        await client.query(
          `INSERT INTO billing_event(
             tenant_id,event_type,subscription_status,payload
           )
           SELECT $1,'plan_change_blocked_usage',status,$2
           FROM tenant_subscription
           WHERE tenant_id=$1`,
          [
            context.tenantId,
            JSON.stringify({
              targetPlanCode:row.code,
              exceeded:Object.fromEntries(exceeded)
            })
          ]
        );
        throw new BadRequestException(
          "Новый тариф ниже текущего использования: "+
          exceeded.map(([key,value])=>
            key+" "+value.used+"/"+value.limit
          ).join(", ")
        );
      }

      const subscription = await client.query<{
        status: string; current_plan_code: string;
      }>(
        `SELECT s.status,p.code AS current_plan_code
         FROM tenant_subscription s
         JOIN billing_plan p ON p.id=s.plan_id
         WHERE s.tenant_id = $1
         FOR UPDATE OF s`,
        [context.tenantId]
      );

      if (!subscription.rows[0]) {
        throw new NotFoundException("Подписка не найдена");
      }

      // Paid subscriptions are activated only via verified YooKassa
      // /payments/saas/start + GET PSP reconciliation, never by self-serve
      // selecting a plan. Free plans can be selected immediately.
      if (subscription.rows[0].current_plan_code === row.code) {
        return { selected: true, planCode: row.code };
      }
      if (BigInt(row.monthly_price_minor) > 0n) {
        throw new ConflictException(
          "Платный тариф активируется только после подтверждённой оплаты"
        );
      }

      await client.query(
        `UPDATE tenant_subscription
         SET plan_id = $2,
             updated_at = now()
         WHERE tenant_id = $1`,
        [context.tenantId, row.id]
      );

      await client.query(
        `INSERT INTO billing_event(
           tenant_id, event_type, subscription_status, payload
         ) VALUES ($1,'plan_selected',$2,$3)`,
        [
          context.tenantId,
          subscription.rows[0].status,
          JSON.stringify({ planCode: row.code })
        ]
      );

      return { selected: true, planCode: row.code };
    });
  }

  private async usageSnapshot(
    client:{
      query:<T=any>(
        text:string,
        values?:unknown[]
      )=>Promise<{rows:T[];rowCount:number|null}>;
    },
    tenantId:string,
    entitlements:Record<string,unknown>
  ):Promise<Record<string,{
    used:number;
    limit:number|null;
    remaining:number|null;
    percent:number|null;
  }>>{
    const counts=await client.query<{
      users:number;
      branches:number;
      warehouses:number;
      service_resources:number;
    }>(
      `SELECT
         (
           SELECT count(*)::integer
           FROM tenant_membership
           WHERE tenant_id=$1 AND status='ACTIVE'
         ) AS users,
         (
           SELECT count(*)::integer
           FROM branch
           WHERE tenant_id=$1 AND status='ACTIVE'
         ) AS branches,
         (
           SELECT count(*)::integer
           FROM warehouse
           WHERE tenant_id=$1 AND status='ACTIVE'
         ) AS warehouses,
         (
           SELECT count(*)::integer
           FROM service_resource
           WHERE tenant_id=$1 AND status='ACTIVE'
         ) AS service_resources`,
      [tenantId]
    );
    const row=counts.rows[0]??{
      users:0,branches:0,warehouses:0,service_resources:0
    };

    const metricMap:Record<string,number>={
      max_users:Number(row.users??0),
      max_branches:Number(row.branches??0),
      max_warehouses:Number(row.warehouses??0),
      max_service_resources:Number(row.service_resources??0)
    };
    const output:Record<string,{
      used:number;
      limit:number|null;
      remaining:number|null;
      percent:number|null;
    }>={};

    for(const [key,used] of Object.entries(metricMap)){
      const raw=entitlements[key];
      const parsed=
        typeof raw==="number"
          ?raw
          :typeof raw==="string"&&/^\d+$/.test(raw)
            ?Number(raw)
            :null;
      const limit=parsed!==null&&Number.isFinite(parsed)?parsed:null;
      output[key]={
        used,
        limit,
        remaining:limit===null?null:Math.max(0,limit-used),
        percent:
          limit===null||limit===0
            ?null
            :Math.min(100,Math.round(used/limit*100))
      };
    }
    return output;
  }

  async history(context: TenantContext): Promise<Array<{
    id: string; type: string; status: string | null;
    amountMinor: string | null; currency: string | null;
    provider: string | null; createdAt: string;
  }>> {
    // Do not return raw event payload or provider_reference:
    // both may contain PII/identifiers intended for provider reconciliation.
    return this.database.withTenantTransaction(context, async (client) => {
      const result = await client.query<{
        id: string; event_type: string;
        subscription_status: string | null; amount_minor: string | null;
        currency: string | null; provider: string | null;
        created_at: Date;
      }>(
        `SELECT id,event_type,subscription_status,
                amount_minor::text,currency,provider,created_at
         FROM billing_event
         WHERE tenant_id=$1
         ORDER BY created_at DESC,id DESC LIMIT 100`,
        [context.tenantId]
      );
      return result.rows.map(row => ({
        id: row.id,
        type: row.event_type,
        status: row.subscription_status,
        amountMinor: row.amount_minor,
        currency: row.currency,
        provider: row.provider,
        createdAt: row.created_at.toISOString()
      }));
    });
  }

  async setCancelAtPeriodEnd(
    context: TenantContext,
    value: boolean
  ): Promise<void> {
    await this.database.withTenantTransaction(context, async (client) => {
      const result = await client.query(
        `UPDATE tenant_subscription
         SET cancel_at_period_end = $2,
             updated_at = now()
         WHERE tenant_id = $1
         RETURNING tenant_id`,
        [context.tenantId, value]
      );

      if (!result.rowCount) throw new NotFoundException("Подписка не найдена");

      await client.query(
        `INSERT INTO billing_event(
           tenant_id, event_type, payload
         ) VALUES ($1,'cancel_at_period_end_changed',$2)`,
        [context.tenantId, JSON.stringify({ value })]
      );
    });
  }
}
