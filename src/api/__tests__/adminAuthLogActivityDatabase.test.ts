import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const db = new PGlite();
const owner = "10000000-0000-4000-8000-000000000001";
const otherOwner = "20000000-0000-4000-8000-000000000002";
const client = "30000000-0000-4000-8000-000000000003";
const operation = "40000000-0000-4000-8000-000000000004";
const expiry = "50000000-0000-4000-8000-000000000005";
const unpairedExpiry = "60000000-0000-4000-8000-000000000006";
const failureAt = "2026-12-09T15:50:23.762Z";
const resultAt = "2026-12-09T16:43:39.942Z";

async function insert(
  id: string,
  event: string,
  context: object,
  options: {
    owner?: string | null;
    version?: string;
    status?: number;
    occurredAt?: string;
    flagged?: boolean;
  } = {},
) {
  const occurredAt = options.occurredAt ?? failureAt;
  await db.query(
    `INSERT INTO api_logs VALUES ($1, $2, NULL, $3, $4, $5, $6, $7)`,
    [
      id,
      options.owner === undefined ? owner : options.owner,
      "/event/" + event,
      options.status ?? 204,
      options.flagged ?? false,
      occurredAt,
      JSON.stringify({
        source: "extension_background",
        extensionVersion: options.version ?? "1.4.49",
        occurredAt,
        context: {
          operationId: operation,
          analyticsClientId: client,
          entryPoint: "scheduled_refresh",
          ...context,
        },
        unsafe: "full diagnostics expire",
      }),
    ],
  );
}

describe("admin auth log activity in Postgres", () => {
  beforeAll(async () => {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE TABLE profiles (id uuid PRIMARY KEY, email text);
      INSERT INTO profiles VALUES ('${owner}', 'seller@example.test');
      CREATE TABLE api_logs (
        id text PRIMARY KEY, user_id uuid, user_email text, endpoint text,
        response_status int, suspicious_activity boolean,
        created_at timestamptz, full_request_body jsonb
      );
    `);
    const sql = readFileSync(
      "migrations/2026-12-09_admin_auth_log_activity.sql",
      "utf8",
    );
    const [ddl, autocommit] = sql.split("COMMIT;");
    await db.exec(ddl + "COMMIT;");
    for (const statement of autocommit
      .split(";")
      .filter((part) => part.trim())) {
      await db.exec(statement);
    }

    await insert("warning", "token_refresh_failed", {});
    await insert(
      "wrong-owner",
      "token_refresh_failed",
      {},
      { owner: otherOwner },
    );
    await insert("anon", "token_refresh_failed", {}, { owner: null });
    await insert(
      "wrong-version",
      "token_refresh_failed",
      {},
      { version: "1.4.52" },
    );
    await insert("wrong-client", "token_refresh_failed", {
      analyticsClientId: expiry,
    });
    await insert("flagged", "token_refresh_failed", {}, { flagged: true });
    await insert("http-error", "token_refresh_failed", {}, { status: 500 });
    await insert("interactive", "token_refresh_failed", {
      entryPoint: "generate",
    });
    await insert(
      "later-warning",
      "token_refresh_failed",
      {},
      { occurredAt: "2026-12-09T17:00:00.000Z" },
    );
    await insert(
      "renewed",
      "auth_session_result",
      {
        resultStatus: "silent_renewed",
        signInRequired: false,
        firstFailureEvent: "token_refresh_failed",
        firstFailureVersion: "1.4.49",
        firstFailureObservedAt: failureAt,
      },
      { version: "1.4.52", occurredAt: resultAt },
    );
    await insert("warning-before-fresh-sign-in", "token_refresh_failed", {
      operationId: "80000000-0000-4000-8000-000000000008",
    });
    await insert(
      "manual-sign-in",
      "auth_session_result",
      {
        operationId: "80000000-0000-4000-8000-000000000008",
        resultStatus: "signed_in",
        signInRequired: false,
        firstFailureEvent: "token_refresh_failed",
      },
      { occurredAt: resultAt },
    );
    await insert("expired", "token_refresh_expired", { operationId: expiry });
    await insert("unpaired", "token_refresh_expired", {
      operationId: unpairedExpiry,
    });
    await insert(
      "signed-in-again",
      "auth_session_result",
      {
        operationId: expiry,
        resultStatus: "signed_in",
        signInRequired: true,
        firstFailureEvent: "token_refresh_expired",
      },
      { occurredAt: resultAt },
    );
    await insert(
      "signed-in",
      "auth_session_result",
      {
        operationId: unpairedExpiry,
        resultStatus: "signed_in",
        signInRequired: false,
      },
      { occurredAt: resultAt },
    );
    await insert("string-boolean", "auth_session_result", {
      resultStatus: "signed_in",
      signInRequired: "true",
    });
    await db.exec("UPDATE api_logs SET full_request_body = NULL");
  }, 20_000);

  afterAll(() => db.close());

  it("removes exactly the matched warnings before pagination and keeps the raw records", async () => {
    const { rows } = await db.query(
      "SELECT id FROM admin_log_activity WHERE auth_warning_resolved ORDER BY id",
    );
    expect(rows).toEqual([
      { id: "expired" },
      { id: "warning" },
      { id: "warning-before-fresh-sign-in" },
    ]);
    const warning = await db.query(
      "SELECT id FROM api_logs WHERE id = 'warning'",
    );
    expect(warning.rows).toEqual([{ id: "warning" }]);
  });

  it("finds required sign-ins and displays the account with a compacted body", async () => {
    const { rows } = await db.query(
      `SELECT id, auth_account_email, admin_auth->>'resultStatus' AS result,
         full_request_body FROM admin_log_activity
       WHERE auth_sign_in_required AND NOT auth_warning_resolved ORDER BY id`,
    );
    expect(rows).toEqual([
      {
        id: "signed-in-again",
        auth_account_email: "seller@example.test",
        result: "signed_in",
        full_request_body: null,
      },
      {
        id: "unpaired",
        auth_account_email: "seller@example.test",
        result: null,
        full_request_body: null,
      },
    ]);
    const privileges = await db.query(
      `SELECT has_table_privilege('anon', 'admin_log_activity', 'SELECT') AS anon,
         has_table_privilege('authenticated', 'admin_log_activity', 'SELECT') AS authenticated,
         has_table_privilege('service_role', 'admin_log_activity', 'SELECT') AS service_role`,
    );
    expect(privileges.rows).toEqual([
      { anon: false, authenticated: false, service_role: true },
    ]);
  });
});
