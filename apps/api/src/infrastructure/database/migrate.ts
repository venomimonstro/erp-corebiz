import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { Pool } from "pg";

// Production migrations must run with the schema-owner credential while API
// and worker use a distinct RLS-constrained runtime account. Development may
// continue using DATABASE_URL for convenience.
const databaseUrl =
  process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("MIGRATION_DATABASE_URL_OR_DATABASE_URL_REQUIRED");
}

const pool = new Pool({ connectionString: databaseUrl });

function normalizeMigrationSql(sql: string): string {
  return sql
    .replace(/^\s*BEGIN;\s*/i, "")
    .replace(/\s*COMMIT;\s*$/i, "");
}

// These historical migrations replace an OUT row type. PostgreSQL requires
// dropping the previous signature before executing the immutable SQL file.
const beforeMigration: Readonly<Record<string, string>> = {
  "028_marketing_sync_worker.sql":
    "DROP FUNCTION IF EXISTS public.corebiz_claim_marketing_sync_job()",
  "046_storefront_public_slug.sql":
    "DROP FUNCTION IF EXISTS public.corebiz_resolve_public_storefront(text)"
};

function historicalSyntax(filename: string, sql: string): string {
  if (filename === "203_accounting_npd.sql") {
    // PL/pgSQL parses an unparenthesized CASE here as part of the IF.
    return sql.replace("IF NEW.tax_rate_bps <> CASE", "IF NEW.tax_rate_bps <> (CASE")
      .replace("END THEN\n    RAISE EXCEPTION 'ACCOUNTING_NPD_RATE_MISMATCH'",
               "END) THEN\n    RAISE EXCEPTION 'ACCOUNTING_NPD_RATE_MISMATCH'");
  }
  return sql;
}

async function migrate(): Promise<void> {
  const client = await pool.connect();

  try {
    await client.query("SELECT pg_advisory_lock(hashtext('corebiz-schema-migrate'))");
    await client.query("SET lock_timeout = '10s'");
    await client.query("SET statement_timeout = '5min'");

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migration (
        filename text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now(),
        checksum_sha256 text
      )
    `);
    // Keep historical filename identity. Existing rows may have NULL checksums:
    // their original source bytes cannot be verified retroactively.
    await client.query(
      "ALTER TABLE schema_migration ADD COLUMN IF NOT EXISTS checksum_sha256 text"
    );

    const migrationsDir = resolve(
      process.cwd(),
      "../../infrastructure/postgres"
    );

    const filenames = (await readdir(migrationsDir))
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort();

    // The trigger in 195 requires a column first added by 196. Keep both
    // historical filenames and checksums, and apply the dependency first.
    const cashAccountMigration = "196_cash_account_legal_entity.sql";
    const integrityMigration = "195_accounting_compliance_integrity.sql";
    const cashAccountIndex = filenames.indexOf(cashAccountMigration);
    const integrityIndex = filenames.indexOf(integrityMigration);
    if (cashAccountIndex > integrityIndex && integrityIndex >= 0) {
      filenames.splice(cashAccountIndex, 1);
      filenames.splice(integrityIndex, 0, cashAccountMigration);
    }

    // An applied filename missing from the repository can indicate a
    // renamed/deleted migration. Never silently replay a renamed SQL file.
    const known = new Set(filenames);
    const historical = await client.query<{ filename: string }>(
      "SELECT filename FROM schema_migration ORDER BY filename"
    );
    const missing = historical.rows
      .map((row) => row.filename)
      .filter((name) => !known.has(name));
    if (missing.length) {
      throw new Error(
        "APPLIED_MIGRATIONS_MISSING_FROM_REPOSITORY: " +
        missing.slice(0, 20).join(", ")
      );
    }

    for (const filename of filenames) {
      const raw = await readFile(resolve(migrationsDir, filename), "utf8");
      const checksum = createHash("sha256").update(raw).digest("hex");
      const applied = await client.query<{
        filename: string;
        checksum_sha256: string | null;
      }>(
        "SELECT filename,checksum_sha256 FROM schema_migration WHERE filename=$1",
        [filename]
      );

      if (applied.rowCount) {
        const previous = applied.rows[0]!.checksum_sha256;
        if (previous && previous !== checksum) {
          throw new Error("MIGRATION_CHECKSUM_MISMATCH: " + filename);
        }
        if (!previous) {
          process.stderr.write(
            "[db] historical checksum unavailable; verify externally: " +
            filename + "\n"
          );
        } else {
          process.stdout.write(`[db] skip verified ${filename}\n`);
        }
        continue;
      }

      const sql = historicalSyntax(filename, normalizeMigrationSql(raw));

      await client.query("BEGIN");
      try {
        const prerequisite = beforeMigration[filename];
        if (prerequisite) await client.query(prerequisite);
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migration(filename,checksum_sha256) VALUES ($1,$2)",
          [filename,checksum]
        );
        await client.query("COMMIT");
        process.stdout.write(`[db] applied ${filename}\n`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error("MIGRATION_FAILED: " + filename, { cause: error });
      }
    }
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock(hashtext('corebiz-schema-migrate'))");
    } catch {
      // Connection cleanup still continues if unlock fails.
    }
    client.release();
    await pool.end();
  }
}

void migrate();
