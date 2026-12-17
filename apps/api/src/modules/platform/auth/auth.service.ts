import { writeBusinessVertical } from "../customization/customization.service";
import {
  SALON_VERTICAL,
  requireSalonVertical,
  salonOnlyForNewCompanies
} from "../customization/new-company-vertical";
import {
  ConflictException,
  Injectable,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
  BadRequestException
} from "@nestjs/common";
import { hash, verify, argon2id } from "argon2";
import type { PoolClient } from "pg";
import { DatabaseService } from "../../../infrastructure/database/database.service";
import type { AuthenticatedRequest } from "./auth.types";
import { generateToken, hashToken } from "./auth.utils";
import { MfaService } from "./mfa.service";

type SessionAuth = NonNullable<AuthenticatedRequest["auth"]>;

type RegisterInput = {
  email: string;
  password: string;
  companyName: string;
  verticalCode?: unknown;
};

type LoginInput = {
  email: string;
  password: string;
  mfaCode?: string;
};

@Injectable()
export class AuthService {
  // Activity telemetry must not perform a PostgreSQL UPDATE on every
  // authenticated API request. Session validation remains DB-backed.
  private readonly sessionTouchAt = new Map<string,number>();
  private static readonly SESSION_TOUCH_INTERVAL_MS = 5*60*1000;
  private static readonly SESSION_TOUCH_CACHE_MAX = 20_000;

  constructor(
    private readonly database: DatabaseService,
    @Optional() private readonly mfa?: MfaService
  ) {}

  async register(input: RegisterInput): Promise<{
    token: string;
    auth: SessionAuth;
  }> {
    const email = this.normalizeEmail(input.email);
    const companyName = input.companyName.trim();

    if (companyName.length < 2 || companyName.length > 160) {
      throw new BadRequestException("Некорректное название компании");
    }

    const salonOnly = salonOnlyForNewCompanies();
    if (salonOnly) requireSalonVertical(input.verticalCode);
    this.validatePassword(input.password);

    const passwordHash = await hash(input.password, {
      type: argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1
    });

    try {
      return await this.database.withTransaction(async (client) => {
        const userResult = await client.query<{
          id: string;
          email: string;
        }>(
          `INSERT INTO app_user(email, password_hash)
           VALUES ($1, $2)
           RETURNING id, email`,
          [email, passwordHash]
        );

        const user = userResult.rows[0];
        if (!user) throw new Error("USER_CREATE_FAILED");

        const slug = `company-${generateToken().slice(0, 10).toLowerCase()}`;
        const tenantResult = await client.query<{
          id: string;
          name: string;
        }>(
          `INSERT INTO tenant(name, slug, salon_only_onboarding)
           VALUES ($1, $2, $3)
           RETURNING id, name`,
          [companyName, slug, salonOnly]
        );

        const tenant = tenantResult.rows[0];
        if (!tenant) throw new Error("TENANT_CREATE_FAILED");

        // Tenant bootstrap is authorized in the scope of the new tenant only.
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant.id]);

        const membershipResult = await client.query<{
          id: string;
        }>(
          `INSERT INTO tenant_membership(tenant_id, user_id, status, is_owner)
           VALUES ($1, $2, 'ACTIVE', true)
           RETURNING id`,
          [tenant.id, user.id]
        );

        const membership = membershipResult.rows[0];
        if (!membership) throw new Error("MEMBERSHIP_CREATE_FAILED");

        if (salonOnly) {
          await writeBusinessVertical(client, {
            tenantId: tenant.id, userId: user.id, membershipId: membership.id
          }, SALON_VERTICAL);
        }

        const token = generateToken();
        const sessionId = await this.createSession(
          client,
          user.id,
          membership.id,
          token,
          false
        );

        await client.query(
          `INSERT INTO audit_event(
             tenant_id, actor_user_id, actor_membership_id,
             action, resource_type, resource_id
           ) VALUES ($1, $2, $3, 'tenant.created', 'tenant', $1::uuid::text)`,
          [tenant.id, user.id, membership.id]
        );

        return {
          token,
          auth: {
            sessionId,
            tenantId: tenant.id,
            tenantName: tenant.name,
            userId: user.id,
            membershipId: membership.id,
            email: user.email,
            isOwner: true,
            mfaRequired: true,
            mfaEnabled: false,
            mfaVerified: false
          }
        };
      });
    } catch (error) {
      if (this.isUniqueViolation(error)) {
        throw new ConflictException("Аккаунт с таким email уже существует");
      }
      throw error;
    }
  }

  async registerInvited(input:{
    email:string;password:string;invitationToken:string
  }):Promise<{token:string;auth:SessionAuth}>{
    if(!input || typeof input.invitationToken!=="string" ||
      input.invitationToken.length<32 || input.invitationToken.length>256){
      throw new BadRequestException("Некорректная ссылка приглашения");
    }
    const email=this.normalizeEmail(input.email);
    this.validatePassword(input.password);
    const passwordHash=await hash(input.password,{
      type:argon2id,memoryCost:19_456,timeCost:2,parallelism:1
    });
    try{
      return await this.database.withTransaction(async client=>{
        const created=await client.query<{id:string;email:string}>(
          `INSERT INTO app_user(email,password_hash)
           VALUES($1,$2) RETURNING id,email`,[email,passwordHash]);
        const user=created.rows[0];
        if(!user)throw new Error("USER_CREATE_FAILED");
        const accepted=await client.query<{tenant_id:string;membership_id:string}>(
          "SELECT * FROM public.corebiz_auth_accept_invitation($1::uuid,$2)",
          [user.id,hashToken(input.invitationToken)]);
        const membership=accepted.rows[0];
        if(!membership)throw new BadRequestException(
          "Приглашение недействительно, просрочено или указана другая почта"
        );
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[
          membership.tenant_id]);
        const tenant=await client.query<{name:string}>(
          "SELECT name FROM tenant WHERE id=$1",[membership.tenant_id]);
        if(!tenant.rows[0])throw new Error("INVITED_TENANT_NOT_FOUND");
        const sessionToken=generateToken();
        const sessionId=await this.createSession(
          client,user.id,membership.membership_id,sessionToken,false);
        return {
          token:sessionToken,
          auth:{
            sessionId,tenantId:membership.tenant_id,
            tenantName:tenant.rows[0].name,
            userId:user.id,membershipId:membership.membership_id,
            email:user.email,isOwner:false,
            mfaRequired:false,mfaEnabled:false,mfaVerified:true
          }
        };
      });
    }catch(error){
      if(this.isUniqueViolation(error))
        throw new ConflictException(
          "Аккаунт уже существует. Войдите и примите приглашение."
        );
      throw error;
    }
  }

  // Identical API response whether the account exists or not.
  // Tokens are persisted only as SHA-256 hashes and never returned to the user.
  async requestPasswordReset(rawEmail: unknown): Promise<void> {
    // The response is intentionally identical for existing and unknown
    // addresses. A durable worker creates the one-time token only when a
    // delivery attempt is actually claimed.
    if(typeof rawEmail!=="string"||rawEmail.length>254||
       !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail.trim())){
      return;
    }
    const email=rawEmail.trim().toLowerCase();
    const result=await this.database.query<{id:string}>(
      `SELECT id FROM app_user
       WHERE lower(email)=$1 AND status='ACTIVE'
       LIMIT 1`,
      [email]
    );
    const user=result.rows[0];
    if(!user)return;

    await this.database.query(
      `SELECT public.corebiz_enqueue_auth_mail(
         $1::uuid,'PASSWORD_RESET'
       )`,
      [user.id]
    );
  }

  async completePasswordReset(
    rawToken: unknown,
    newPassword: unknown
  ): Promise<void> {
    if (typeof rawToken !== "string" ||
        !/^[A-Za-z0-9_-]{40,128}$/.test(rawToken)) {
      throw new BadRequestException("Ссылка недействительна или устарела");
    }
    if (typeof newPassword !== "string") {
      throw new BadRequestException("Некорректный пароль");
    }
    this.validatePassword(newPassword);
    // Verify the token BEFORE expensive Argon2 work; the final locked query
    // below rechecks it to prevent use-after-expiration and double redemption.
    const preflight = await this.database.query<{ user_id: string }>(
      "SELECT t.user_id FROM password_reset_token t JOIN app_user u ON u.id=t.user_id WHERE t.token_hash=$1 AND t.consumed_at IS NULL AND t.expires_at>now() AND u.status='ACTIVE' LIMIT 1",
      [hashToken(rawToken)]
    );
    if (!preflight.rows[0]) {
      throw new BadRequestException("Ссылка недействительна или устарела");
    }
    const passwordHash = await hash(newPassword, {
      type: argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1
    });
    await this.database.withTransaction(async client => {
      // Same order as reset issuance: user row before token row. Preflight
      // alone is not authorization; the token is checked again under lock.
      const owner = await client.query<{id:string}>(
        "SELECT id FROM app_user WHERE id=$1 AND status='ACTIVE' FOR UPDATE",
        [preflight.rows[0]!.user_id]
      );
      if (!owner.rows[0]) {
        throw new BadRequestException("Ссылка недействительна или устарела");
      }
      const found = await client.query<{user_id:string}>(
        `SELECT t.user_id
         FROM password_reset_token t
         JOIN app_user u ON u.id=t.user_id
         WHERE t.token_hash=$1
           AND t.consumed_at IS NULL
           AND t.expires_at>now()
           AND u.status='ACTIVE'
         FOR UPDATE OF t`, [hashToken(rawToken)]
      );
      const row=found.rows[0];
      if(!row)throw new BadRequestException(
        "Ссылка недействительна или устарела"
      );
      await client.query(
        "UPDATE app_user SET password_hash=$2,updated_at=now() WHERE id=$1",
        [row.user_id,passwordHash]
      );
      await client.query(
        `UPDATE password_reset_token
         SET consumed_at=now()
         WHERE user_id=$1 AND consumed_at IS NULL`, [row.user_id]
      );
      await client.query(
        `UPDATE user_session SET revoked_at=now()
         WHERE user_id=$1 AND revoked_at IS NULL`, [row.user_id]
      );
    });
  }

  async login(input: LoginInput): Promise<{
    token: string;
    auth: SessionAuth;
  }> {
    const email = this.normalizeEmail(input.email);

    const result = await this.database.query<{
      id: string;
      email: string;
      password_hash: string | null;
      membership_id: string;
      tenant_id: string;
      tenant_name: string;
      is_owner: boolean;
      mfa_required: boolean;
      mfa_enabled: boolean;
    }>(
      "SELECT * FROM public.corebiz_auth_login_identity_v2($1)",
      [email]
    );

    const user = result.rows[0];

    if (
      !user?.password_hash ||
      !(await verify(user.password_hash, input.password))
    ) {
      throw new UnauthorizedException("Неверный email или пароль");
    }

    let mfaVerified=!user.mfa_required;
    if(user.mfa_enabled){
      if(!input.mfaCode){
        throw new UnauthorizedException({
          code:"MFA_REQUIRED",
          message:"Введите код приложения-аутентификатора или резервный код"
        });
      }
      if(!this.mfa){
        throw new ServiceUnavailableException(
          "Сервис двухфакторной защиты недоступен"
        );
      }
      if(!await this.mfa.verifyLogin(user.id,input.mfaCode)){
        throw new UnauthorizedException({
          code:"MFA_INVALID",
          message:"Неверный код двухфакторной защиты"
        });
      }
      mfaVerified=true;
    }

    return this.database.withTransaction(async (client) => {
      const token = generateToken();
      const sessionId = await this.createSession(
        client,
        user.id,
        user.membership_id,
        token,
        mfaVerified
      );

      await client.query("SELECT set_config('app.tenant_id', $1, true)", [user.tenant_id]);

      await client.query(
        `INSERT INTO audit_event(
           tenant_id, actor_user_id, actor_membership_id,
           action, resource_type, resource_id
         ) VALUES ($1, $2, $3, 'auth.login', 'session', $4)`,
        [user.tenant_id, user.id, user.membership_id, sessionId]
      );

      return {
        token,
        auth: {
          sessionId,
          tenantId: user.tenant_id,
          tenantName: user.tenant_name,
          userId: user.id,
          membershipId: user.membership_id,
          email: user.email,
          isOwner: user.is_owner,
          mfaRequired: user.mfa_required,
          mfaEnabled: user.mfa_enabled,
          mfaVerified
        }
      };
    });
  }

  async logout(sessionId: string): Promise<void> {
    this.sessionTouchAt.delete(sessionId);
    await this.database.query(
      "UPDATE user_session SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL",
      [sessionId]
    );
  }

  async resolveSession(token: string): Promise<SessionAuth | null> {
    const result = await this.database.query<{
      session_id: string;
      user_id: string;
      email: string;
      membership_id: string;
      tenant_id: string;
      tenant_name: string;
      is_owner: boolean;
      mfa_required: boolean;
      mfa_enabled: boolean;
      mfa_verified: boolean;
    }>("SELECT * FROM public.corebiz_auth_resolve_session_v2($1)", [hashToken(token)]);

    const row = result.rows[0];
    if (!row) return null;

    // A busy authenticated client may issue hundreds of API calls per minute.
    // Never write user_session on each request: this causes row contention,
    // WAL pressure and potentially degrades PostgreSQL under 99.9% SLO load.
    const now=Date.now();
    const previous=this.sessionTouchAt.get(row.session_id)??0;
    if(now-previous>=AuthService.SESSION_TOUCH_INTERVAL_MS) {
      // Mark BEFORE launching the best-effort write: concurrent requests
      // do not trigger an unbounded number of DB updates for one session.
      this.sessionTouchAt.delete(row.session_id);
      this.sessionTouchAt.set(row.session_id,now);
      if(this.sessionTouchAt.size>AuthService.SESSION_TOUCH_CACHE_MAX) {
        const oldest=this.sessionTouchAt.keys().next().value;
        if(oldest!==undefined)this.sessionTouchAt.delete(oldest);
      }
      void this.database.query(
        `UPDATE user_session SET last_seen_at=now()
         WHERE id=$1 AND
           (last_seen_at IS NULL OR last_seen_at<now()-interval '4 minutes')`,
        [row.session_id]
      ).catch(()=>{
        // Session authentication does not depend on activity telemetry.
      });
    }

    return {
      sessionId: row.session_id,
      tenantId: row.tenant_id,
      tenantName: row.tenant_name,
      userId: row.user_id,
      membershipId: row.membership_id,
      email: row.email,
      isOwner: row.is_owner,
      mfaRequired: row.mfa_required,
      mfaEnabled: row.mfa_enabled,
      mfaVerified: row.mfa_verified
    };
  }

  async switchTenant(
    sessionId: string,
    userId: string,
    membershipId: string
  ): Promise<void> {
    const result = await this.database.query<{ switched: boolean }>(
      "SELECT public.corebiz_auth_switch_tenant($1::uuid, $2::uuid, $3::uuid) AS switched",
      [sessionId, userId, membershipId]
    );
    if (result.rows[0]?.switched !== true) {
      throw new UnauthorizedException("Компания недоступна");
    }
  }

  async listMemberships(userId: string): Promise<
    Array<{
      membershipId: string;
      tenantId: string;
      tenantName: string;
      isOwner: boolean;
    }>
  > {
    const result = await this.database.query<{
      membership_id: string;
      tenant_id: string;
      tenant_name: string;
      is_owner: boolean;
    }>("SELECT * FROM public.corebiz_auth_memberships($1::uuid)", [userId]);

    return result.rows.map((row) => ({
      membershipId: row.membership_id,
      tenantId: row.tenant_id,
      tenantName: row.tenant_name,
      isOwner: row.is_owner
    }));
  }

  private async createSession(
    client: PoolClient,
    userId: string,
    membershipId: string,
    token: string,
    mfaVerified: boolean
  ): Promise<string> {
    const result = await client.query<{ id: string }>(
      `INSERT INTO user_session(
         user_id,session_hash,active_membership_id,expires_at,last_seen_at,
         mfa_verified_at
       ) VALUES(
         $1,$2,$3,now()+interval '30 days',now(),
         CASE WHEN $4::boolean THEN now() ELSE NULL END
       )
       RETURNING id`,
      [userId,hashToken(token),membershipId,mfaVerified]
    );

    const row = result.rows[0];
    if (!row) throw new Error("SESSION_CREATE_FAILED");

    // Bound stolen/forgotten browser sessions. Keep the 10 newest active
    // sessions and revoke older ones atomically with login/registration.
    await client.query(
      `UPDATE user_session
       SET revoked_at=now()
       WHERE id IN (
         SELECT id FROM user_session
         WHERE user_id=$1
           AND id<>$2
           AND revoked_at IS NULL
           AND expires_at>now()
         ORDER BY created_at DESC,id DESC
         OFFSET 9
       )`,
      [userId,row.id]
    );

    return row.id;
  }

  private normalizeEmail(value: string): string {
    const email = value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException("Некорректный email");
    }
    return email;
  }

  private validatePassword(password: string): void {
    if (password.length < 12 || password.length > 200) {
      throw new BadRequestException(
        "Пароль должен содержать не менее 12 символов"
      );
    }
    if (new Set(password).size < 4) {
      throw new BadRequestException("Пароль слишком простой");
    }
    const normalized=password.toLowerCase().replace(/\s+/g,"");
    const common=new Set([
      "123456789012","qwerty123456","password1234",
      "password12345","letmein123456","admin12345678",
      "corebiz123456","corebizpassword"
    ]);
    if (common.has(normalized)) {
      throw new BadRequestException("Выберите менее распространённый пароль");
    }
  }

  private isUniqueViolation(error: unknown): boolean {
    return Boolean(
      error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "23505"
    );
  }
}
