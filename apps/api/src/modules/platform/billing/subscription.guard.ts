import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable
} from "@nestjs/common";
import type { Request } from "express";
import type { TenantContext } from "@corebiz/contracts";
import type { AuthenticatedRequest } from "../auth/auth.types";
import { BillingService } from "./billing.service";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

@Injectable()
export class SubscriptionGuard implements CanActivate {
  constructor(private readonly billing: BillingService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request =
      context.switchToHttp().getRequest<AuthenticatedRequest & Request>();

    if (!request.auth) return true;

    const tenantContext: TenantContext = {
      tenantId: request.auth.tenantId,
      userId: request.auth.userId,
      membershipId: request.auth.membershipId
    };

    const state = await this.billing.evaluate(tenantContext);

    if (state !== "READ_ONLY") return true;
    if (SAFE_METHODS.has(request.method.toUpperCase())) return true;

    const cleanPath = (request.originalUrl || request.url).split("?")[0] ?? "";
    if (cleanPath === "/api/v1/billing/select-plan" ||
        cleanPath === "/api/v1/billing/cancel-at-period-end" ||
        cleanPath === "/api/v1/payments/saas/start" ||
        cleanPath === "/api/v1/auth/logout" ||
        cleanPath === "/api/v1/auth/switch-tenant") return true;
    if (request.method.toUpperCase() === "POST" &&
        (cleanPath === "/api/v1/support/tickets" ||
         /^\/api\/v1\/support\/tickets\/[0-9a-f-]{36}\/reply$/i.test(cleanPath))) {
      return true;
    }
    // READ_ONLY accounts can still verify their email before renewing.
    // Tenant subscription of an operator's own workspace does not control
    // platform administration. The SQL function authenticates the operator
    // again against the session and the dedicated platform_operator registry.
    if (/^\/api\/v1\/platform-operations\/tenants\/[0-9a-f-]{36}\/suspension$/i.test(cleanPath))
      return true;
    if (cleanPath === "/api/v1/auth/email-verification/request" ||
        cleanPath === "/api/v1/auth/email-verification/complete" ||
        cleanPath === "/api/v1/auth/password-reset/request" ||
        cleanPath === "/api/v1/auth/password-reset/complete" ||
        cleanPath === "/api/v1/auth/mfa/begin" ||
        cleanPath === "/api/v1/auth/mfa/confirm" ||
        cleanPath === "/api/v1/auth/mfa/verify-session" ||
        cleanPath === "/api/v1/auth/mfa/recovery/rotate" ||
        cleanPath === "/api/v1/auth/mfa/disable") return true;

    throw new HttpException(
      "Рабочее пространство доступно только для чтения. Обновите подписку.",
      HttpStatus.PAYMENT_REQUIRED
    );
  }
}
