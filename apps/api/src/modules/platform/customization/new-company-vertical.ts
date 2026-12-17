import { BadRequestException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { BUSINESS_VERTICAL_LIST, BUSINESS_VERTICALS } from "./business-verticals";

export const SALON_VERTICAL = "BEAUTY_SALON";

export function salonOnlyForNewCompanies(): boolean {
  return process.env.COREBIZ_SALON_ONLY_ONBOARDING !== "false";
}

export function availableBusinessVerticals(salonOnly: boolean) {
  return salonOnly ? [BUSINESS_VERTICALS[SALON_VERTICAL]] : BUSINESS_VERTICAL_LIST;
}

export function requireSalonVertical(input: unknown): void {
  if (input === undefined) return; // Older clients omit the choice.
  if (typeof input !== "string" || input.trim().toUpperCase() !== SALON_VERTICAL) {
    throw new BadRequestException("Для новых компаний доступен тип «Салон красоты»");
  }
}

export async function salonOnlyForTenant(client: PoolClient, tenantId: string): Promise<boolean> {
  if (!salonOnlyForNewCompanies()) return false;
  const result = await client.query<{ salon_only_onboarding: boolean }>(
    "SELECT salon_only_onboarding FROM tenant WHERE id=$1",
    [tenantId]
  );
  return result.rows[0]?.salon_only_onboarding === true;
}
