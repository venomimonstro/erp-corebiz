import { createHmac } from "node:crypto";

// Generate a code from a disposable account's enrollment secret.
export function smokeTotp(secret, time = Date.now()) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes = [];
  let bits = 0;
  let buffer = 0;
  for (const char of secret) {
    const value = alphabet.indexOf(char);
    if (value < 0) throw new Error("Invalid disposable MFA secret");
    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(time / 30000)));
  const digest = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  return String((digest.readUInt32BE(digest[19] & 15) & 0x7fffffff) % 1_000_000)
    .padStart(6, "0");
}
