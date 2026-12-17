import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import type { TenantContext } from "@corebiz/contracts";
import { DatabaseService } from "../../../infrastructure/database/database.service";
import { AuthorizationService } from "../../platform/authorization/authorization.service";

@Injectable()
export class PartyService {
  constructor(
    private readonly database: DatabaseService,
    private readonly authorization: AuthorizationService
  ) {}

  async list(context: TenantContext): Promise<Array<{
    id: string;
    type: string;
    displayName: string;
    responsibleMembershipId: string | null;
    phone: string | null;
    email: string | null;
  }>> {
    const scope = await this.authorization.resolveScope(context, "crm.read");
    if (!scope) return [];

    const scopedMembershipIds =
      await this.authorization.membershipIdsForScope(context, scope);

    return this.database.withTenantTransaction(context, async (client) => {
      const values: unknown[] = [context.tenantId];
      let scopeSql = "";

      if (scopedMembershipIds) {
        values.push(scopedMembershipIds);
        scopeSql = `AND p.responsible_membership_id = ANY($${values.length}::uuid[])`;
      }

      const result = await client.query<{
        id: string;
        type: string;
        display_name: string;
        responsible_membership_id: string | null;
        phone: string | null;
        email: string | null;
      }>(
        `SELECT
           p.id,
           p.type,
           p.display_name,
           p.responsible_membership_id,
           (
             SELECT pc.value FROM party_contact pc
             WHERE pc.party_id = p.id AND pc.type = 'PHONE'
             ORDER BY pc.is_primary DESC, pc.created_at ASC
             LIMIT 1
           ) AS phone,
           (
             SELECT pc.value FROM party_contact pc
             WHERE pc.party_id = p.id AND pc.type = 'EMAIL'
             ORDER BY pc.is_primary DESC, pc.created_at ASC
             LIMIT 1
           ) AS email
         FROM party p
         WHERE p.tenant_id = $1
           AND p.status = 'ACTIVE'
           AND EXISTS (
             SELECT 1 FROM party_role pr
             WHERE pr.party_id = p.id AND pr.role = 'CUSTOMER'
           )
           ${scopeSql}
         ORDER BY p.updated_at DESC
         LIMIT 500`,
        values
      );

      return result.rows.map((row) => ({
        id: row.id,
        type: row.type,
        displayName: row.display_name,
        responsibleMembershipId: row.responsible_membership_id,
        phone: row.phone,
        email: row.email
      }));
    });
  }

  async create(
    context: TenantContext,
    input: {
      type?: "PERSON" | "ORGANIZATION";
      displayName: string;
      phone?: string;
      email?: string;
      responsibleMembershipId?: string;
      idempotencyKey?: string;
      deduplicateContacts?: boolean;
    }
  ): Promise<{ id: string; displayName: string; reused?: boolean }> {
    const scope = await this.authorization.resolveScope(context, "crm.write");
    if (!scope) throw new BadRequestException("Недостаточно прав");

    const scopedMembershipIds =
      await this.authorization.membershipIdsForScope(context, scope);

    const displayName = input.displayName.trim();
    if (displayName.length < 2 || displayName.length > 200) {
      throw new BadRequestException("Некорректное имя клиента");
    }

    const idempotencyKey = input.idempotencyKey?.trim() || null;
    if (idempotencyKey && (idempotencyKey.length < 8 || idempotencyKey.length > 180)) {
      throw new BadRequestException("Некорректный ключ идемпотентности клиента");
    }

    const responsibleMembershipId =
      input.responsibleMembershipId ?? context.membershipId;

    if (
      scopedMembershipIds &&
      !scopedMembershipIds.includes(responsibleMembershipId)
    ) {
      throw new BadRequestException("Ответственный сотрудник недоступен");
    }

    return this.database.withTenantTransaction(context, async (client) => {
      const normalizedPhone = input.phone?.trim() || "";
      const normalizedEmail = input.email?.trim().toLowerCase() || "";
      const fingerprint = JSON.stringify({
        type: input.type ?? "PERSON",
        displayName,
        phone: normalizedPhone,
        email: normalizedEmail,
        responsibleMembershipId
      });

      if (idempotencyKey) {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [context.tenantId + "|party-create|" + idempotencyKey]
        );

        const existing = await client.query<{
          fingerprint: string;
          party_id: string;
          display_name: string;
        }>(
          `SELECT i.fingerprint,i.party_id,p.display_name
           FROM party_create_idempotency i
           JOIN party p
             ON p.tenant_id=i.tenant_id AND p.id=i.party_id
           WHERE i.tenant_id=$1 AND i.idempotency_key=$2`,
          [context.tenantId,idempotencyKey]
        );

        const row = existing.rows[0];
        if (row) {
          if (row.fingerprint !== fingerprint) {
            throw new ConflictException(
              "Ключ идемпотентности уже использован с другими данными клиента"
            );
          }

          return {
            id: row.party_id,
            displayName: row.display_name,
            reused: true
          };
        }
      }

      if (input.deduplicateContacts) {
        if (!normalizedPhone && !normalizedEmail) {
          throw new BadRequestException(
            "Для дедупликации требуется телефон или email"
          );
        }

        const contactKey=[
          normalizedPhone ? "p:"+normalizedPhone : "",
          normalizedEmail ? "e:"+normalizedEmail : ""
        ].filter(Boolean).join("|");

        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [context.tenantId+"|party-contact|"+contactKey]
        );

        const matches=await client.query<{
          id:string;
          display_name:string;
          responsible_membership_id:string|null;
        }>(
          `SELECT DISTINCT
             p.id,p.display_name,p.responsible_membership_id
           FROM party p
           JOIN party_contact pc
             ON pc.tenant_id=p.tenant_id AND pc.party_id=p.id
           WHERE p.tenant_id=$1 AND p.status='ACTIVE'
             AND (
               ($2<>'' AND pc.type='PHONE' AND pc.value=$2)
               OR
               ($3<>'' AND pc.type='EMAIL' AND lower(pc.value)=lower($3))
             )
           ORDER BY p.id
           LIMIT 3`,
          [context.tenantId,normalizedPhone,normalizedEmail]
        );

        if((matches.rowCount ?? 0)>1){
          throw new ConflictException(
            "Контакт связан с несколькими карточками клиента; требуется объединение дублей"
          );
        }

        const existingContact=matches.rows[0];
        if(existingContact){
          if(
            scopedMembershipIds &&
            (
              !existingContact.responsible_membership_id ||
              !scopedMembershipIds.includes(
                existingContact.responsible_membership_id
              )
            )
          ){
            throw new BadRequestException(
              "Существующий клиент недоступен текущему сотруднику"
            );
          }

          await client.query(
            `INSERT INTO party_role(tenant_id,party_id,role)
             VALUES($1,$2,'CUSTOMER')
             ON CONFLICT DO NOTHING`,
            [context.tenantId,existingContact.id]
          );

          for(const contact of [
            normalizedPhone
              ? {type:"PHONE",value:normalizedPhone}
              : null,
            normalizedEmail
              ? {type:"EMAIL",value:normalizedEmail}
              : null
          ].filter(Boolean) as Array<{type:string;value:string}>){
            await client.query(
              `INSERT INTO party_contact(
                 tenant_id,party_id,type,value,is_primary
               )
               SELECT $1,$2,$3,$4,true
               WHERE NOT EXISTS(
                 SELECT 1 FROM party_contact
                 WHERE tenant_id=$1 AND party_id=$2
                   AND type=$3 AND lower(value)=lower($4)
               )`,
              [
                context.tenantId,existingContact.id,
                contact.type,contact.value
              ]
            );
          }

          if(idempotencyKey){
            await client.query(
              `INSERT INTO party_create_idempotency(
                 tenant_id,idempotency_key,fingerprint,party_id
               ) VALUES($1,$2,$3,$4)
               ON CONFLICT(tenant_id,idempotency_key) DO NOTHING`,
              [
                context.tenantId,idempotencyKey,fingerprint,
                existingContact.id
              ]
            );
          }

          return {
            id:existingContact.id,
            displayName:existingContact.display_name,
            reused:true
          };
        }
      }

      const responsible = await client.query(
        `SELECT 1 FROM tenant_membership
         WHERE tenant_id = $1 AND id = $2 AND status = 'ACTIVE'`,
        [context.tenantId, responsibleMembershipId]
      );

      if (!responsible.rowCount) {
        throw new BadRequestException("Ответственный сотрудник недоступен");
      }

      const result = await client.query<{ id: string; display_name: string }>(
        `INSERT INTO party(
           tenant_id, type, display_name, responsible_membership_id
         ) VALUES ($1, $2, $3, $4)
         RETURNING id, display_name`,
        [
          context.tenantId,
          input.type ?? "PERSON",
          displayName,
          responsibleMembershipId
        ]
      );

      const party = result.rows[0];
      if (!party) throw new Error("PARTY_CREATE_FAILED");

      await client.query(
        `INSERT INTO party_role(tenant_id, party_id, role)
         VALUES ($1, $2, 'CUSTOMER')`,
        [context.tenantId, party.id]
      );

      for (const contact of [
        input.phone ? { type: "PHONE", value: input.phone.trim() } : null,
        input.email
          ? { type: "EMAIL", value: input.email.trim().toLowerCase() }
          : null
      ].filter(Boolean) as Array<{ type: string; value: string }>) {
        if (!contact.value) continue;

        await client.query(
          `INSERT INTO party_contact(
             tenant_id, party_id, type, value, is_primary
           ) VALUES ($1, $2, $3, $4, true)`,
          [context.tenantId, party.id, contact.type, contact.value]
        );
      }

      if (idempotencyKey) {
        await client.query(
          `INSERT INTO party_create_idempotency(
             tenant_id,idempotency_key,fingerprint,party_id
           ) VALUES ($1,$2,$3,$4)`,
          [
            context.tenantId,
            idempotencyKey,
            fingerprint,
            party.id
          ]
        );
      }

      await client.query(
        `INSERT INTO audit_event(
           tenant_id, actor_user_id, actor_membership_id,
           action, resource_type, resource_id, after_data
         ) VALUES ($1, $2, $3, 'party.customer_created', 'party', $4, $5)`,
        [
          context.tenantId,
          context.userId,
          context.membershipId,
          party.id,
          JSON.stringify({ displayName })
        ]
      );

      return { id: party.id, displayName: party.display_name };
    });
  }
}
