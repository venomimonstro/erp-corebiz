import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { smokeTotp } from "./smoke-totp.mjs";

assert.equal(process.env.COREBIZ_CONFIRM_DISPOSABLE_DB, "YES");
const base = new URL(process.env.COREBIZ_SMOKE_BASE_URL);
assert.equal(base.protocol, "http:");
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(base.hostname));
assert.ok(!base.username && !base.password);

let cookie = "";
async function request(method, path, body) {
  const response = await fetch(new URL("/api/v1" + path, base), {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    headers: {
      Origin: process.env.COREBIZ_SMOKE_WEB_ORIGIN ?? "http://localhost:3000",
      Cookie: cookie,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });
  assert.equal(response.status, method === "POST" ? 201 : 200, method + " " + path);
  const session = response.headers.get("set-cookie");
  if (session?.startsWith("corebiz_session=")) cookie = session.split(";")[0];
  const result = await response.json();
  assert.equal(result.ok, true, path);
  return result.data;
}

const run = randomUUID();
assert.equal((await request("GET", "/health/ready")).status, "ok");
await request("POST", "/auth/register", {
  email: run + "@example.invalid", password: "Fixture-" + run, companyName: "Disposable salon"
});
const mfa = await request("POST", "/auth/mfa/begin");
await request("POST", "/auth/mfa/confirm", { code: smokeTotp(mfa.secret) });
await request("PUT", "/customization/business-vertical", { verticalCode: "BEAUTY_SALON" });
const service = await request("POST", "/service/catalog", {
  name: "Test haircut", durationMinutes: 60, priceMinor: "250000", currency: "RUB"
});
const resource = await request("POST", "/service/resources", {
  type: "EMPLOYEE", name: "Test specialist", capacity: 1, timezone: "Europe/Moscow"
});
await request("PUT", "/service/resources/" + resource.id + "/schedule", {
  windows: Array.from({ length: 7 }, (_, i) => ({
    weekday: i + 1, startMinute: 0, endMinute: 1440
  }))
});
const party = await request("POST", "/crm/customers", { type: "PERSON", displayName: "Test client" });
const start = new Date(Date.now() + 72 * 3600_000);
start.setUTCMinutes(0, 0, 0);
const input = {
  serviceId: service.id, resourceIds: [resource.id], partyId: party.id,
  startsAt: start.toISOString(), source: "API", idempotencyKey: run
};
const booking = await request("POST", "/service/bookings", input);
assert.equal((await request("POST", "/service/bookings", input)).id, booking.id);
const detail = await request("GET", "/service/bookings/" + booking.id);
assert.equal(detail.party_id, party.id);
assert.equal(detail.price_minor_snapshot, "250000");
assert.ok(detail.billing.invoiceId && detail.billing.obligationId);
const invoices = await request("GET", "/finance/invoices");
assert.equal(invoices.length, 1);
const [invoice] = invoices;
assert.equal(invoice.id, detail.billing.invoiceId);
assert.equal(invoice.source_type, "SERVICE_BOOKING_CHARGE");
assert.equal(invoice.source_id, detail.billing.id);
assert.equal(invoice.obligation_id, detail.billing.obligationId);
assert.equal(invoice.party_id, party.id);
assert.equal(invoice.currency, "RUB");
assert.equal(invoice.amount_minor, "250000");
assert.equal(invoice.settled_minor, "0");
console.log("PASS: salon booking, idempotent retry, exactly one linked unpaid invoice");
