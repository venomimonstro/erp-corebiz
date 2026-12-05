export type AppEnv = Readonly<{
  nodeEnv: "development" | "test" | "production";
  apiPort: number;
  databaseUrl: string;
  redisUrl: string;
  sessionSecret: string;
  webOrigin: string;
}>;

let cached: AppEnv | undefined;

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`ENV_${name}_REQUIRED`);
  return value;
}

function parsePort(value: string | undefined): number {
  const parsed = Number(value ?? "4000");
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
    throw new Error("ENV_API_PORT_INVALID");
  }
  return parsed;
}

function validHttpsUrl(name:string,value:string):void{
  let url:URL;
  try{url=new URL(value);}catch{throw new Error(`ENV_${name}_INVALID`);}
  if(url.protocol!=="https:"||url.username||url.password){
    throw new Error(`ENV_${name}_HTTPS_REQUIRED`);
  }
}

function validateProductionSecurity(webOrigin:string):void{
  validHttpsUrl("WEB_ORIGIN",webOrigin);

  const mfaKey=required("COREBIZ_MFA_ENCRYPTION_KEY");
  let decoded:Buffer;
  try{decoded=Buffer.from(mfaKey,"base64");}
  catch{throw new Error("ENV_COREBIZ_MFA_ENCRYPTION_KEY_INVALID");}
  if(decoded.length!==32){
    throw new Error("ENV_COREBIZ_MFA_ENCRYPTION_KEY_INVALID");
  }

  const mailKey=required("COREBIZ_UNISENDER_GO_KEY");
  if(mailKey.length<16)throw new Error("ENV_COREBIZ_UNISENDER_GO_KEY_INVALID");
  const sender=required("COREBIZ_EMAIL_SENDER");
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sender)){
    throw new Error("ENV_COREBIZ_EMAIL_SENDER_INVALID");
  }
  const webhook=required("COREBIZ_UNISENDER_WEBHOOK_AUTH");
  if(webhook.length<32){
    throw new Error("ENV_COREBIZ_UNISENDER_WEBHOOK_AUTH_TOO_SHORT");
  }

  // Attachments are a separately operated capability. A new SaaS instance
  // may launch CRM/ERP before private object storage is connected, but the
  // attachment endpoints themselves remain fail-closed in production.
  if(process.env.COREBIZ_SUPPORT_ATTACHMENTS_ENABLED==="true"){
    const storageEndpoint=required("COREBIZ_STORAGE_ENDPOINT");
    validHttpsUrl("COREBIZ_STORAGE_ENDPOINT",storageEndpoint);
    required("COREBIZ_STORAGE_BUCKET");
    required("COREBIZ_STORAGE_ACCESS_KEY");
    required("COREBIZ_STORAGE_SECRET_KEY");

    const scanner=required("COREBIZ_FILE_SCAN_URL");
    validHttpsUrl("COREBIZ_FILE_SCAN_URL",scanner);
    const scannerToken=required("COREBIZ_FILE_SCAN_TOKEN");
    if(scannerToken.length<24){
      throw new Error("ENV_COREBIZ_FILE_SCAN_TOKEN_TOO_SHORT");
    }
  }

  // Monthly SaaS checkout is optional for non-commercial/staging installs,
  // but a production installer enabling billing must fail before accepting
  // traffic unless the platform YooKassa contour is complete.
  if(process.env.COREBIZ_SAAS_BILLING_ENABLED==="true"){
    const shopId=required("COREBIZ_SAAS_YOOKASSA_SHOP_ID");
    if(!/^\d{3,30}$/.test(shopId)){
      throw new Error("ENV_COREBIZ_SAAS_YOOKASSA_SHOP_ID_INVALID");
    }
    const secret=required("COREBIZ_SAAS_YOOKASSA_SECRET");
    if(secret.length<8||secret.length>300){
      throw new Error("ENV_COREBIZ_SAAS_YOOKASSA_SECRET_INVALID");
    }
    const returnOrigin=required("COREBIZ_PAYMENT_RETURN_ORIGIN");
    validHttpsUrl("COREBIZ_PAYMENT_RETURN_ORIGIN",returnOrigin);
    const encryptionKey=required("COREBIZ_PAYMENT_ENCRYPTION_KEY");
    if(!/^[0-9a-f]{64}$/i.test(encryptionKey)){
      throw new Error("ENV_COREBIZ_PAYMENT_ENCRYPTION_KEY_INVALID");
    }

    if(required("COREBIZ_SAAS_FISCAL_ENABLED")!=="true"){
      throw new Error("ENV_COREBIZ_SAAS_FISCAL_ENABLED_REQUIRED");
    }
    const vat=Number(required("COREBIZ_SAAS_FISCAL_VAT_CODE"));
    if(!Number.isInteger(vat)||vat<1||vat>12){
      throw new Error("ENV_COREBIZ_SAAS_FISCAL_VAT_CODE_INVALID");
    }
    const taxRaw=process.env.COREBIZ_SAAS_TAX_SYSTEM_CODE?.trim();
    if(taxRaw){
      const tax=Number(taxRaw);
      if(!Number.isInteger(tax)||tax<1||tax>6){
        throw new Error("ENV_COREBIZ_SAAS_TAX_SYSTEM_CODE_INVALID");
      }
    }
  }
}

export function getEnv(): AppEnv {
  if (cached) return cached;

  const nodeEnv = process.env.NODE_ENV ?? "development";
  if (!["development", "test", "production"].includes(nodeEnv)) {
    throw new Error("ENV_NODE_ENV_INVALID");
  }

  const sessionSecret = required("SESSION_SECRET");
  if (nodeEnv === "production" && sessionSecret.length < 32) {
    throw new Error("ENV_SESSION_SECRET_TOO_SHORT");
  }

  const webOrigin=required("WEB_ORIGIN");
  if(nodeEnv==="production"){
    validateProductionSecurity(webOrigin);
  }

  cached = {
    nodeEnv: nodeEnv as AppEnv["nodeEnv"],
    apiPort: parsePort(process.env.API_PORT),
    databaseUrl: required("DATABASE_URL"),
    redisUrl: required("REDIS_URL"),
    sessionSecret,
    webOrigin
  };

  return cached;
}
