import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const query = await readFile(new URL("catalog.sql", import.meta.url), "utf8");
const plain = query
  .replace(/^--.*$/gm, "")
  .replace(/'[^']*'/g, "''")
  .trim();
assert.match(plain, /^WITH\s/i);
assert.equal(plain.split(";").length, 2);
assert.doesNotMatch(
  plain,
  /\b(insert|update|delete|create|drop|alter|execute|call|copy|truncate|grant|revoke|do)\b/i,
);
assert.doesNotMatch(
  plain,
  /\b(public|auth|storage|vault|supabase_migrations)\./i,
);

// An empty database must produce explicit gaps, not a false pass. This does
// not open a Supabase client, load a URL or connect to a hosted database.
const db = new PGlite();
try {
  const { rows } = await db.query(query);
  const byArea = Object.fromEntries(rows.map((row) => [row.area, row]));
  assert.equal(
    rows.reduce((sum, row) => sum + Number(row.checks), 0),
    118,
  );
  for (const area of [
    "trial",
    "account",
    "model",
    "support",
    "store",
    "desktop",
  ]) {
    assert.ok(byArea[area].review.length > 0, area);
    assert.equal(Number(byArea[area].matched), 0, area);
  }
  assert.ok(byArea.trial.review.includes("admit_paid_guest"));
  assert.ok(byArea.trial.review.includes("auth.users.raw_app_meta_data"));
  assert.ok(
    byArea.account.review.includes("on_auth_user_created_create_profile"),
  );
  assert.ok(byArea.store.review.includes("ledger purchase and adjustment"));
  assert.deepEqual(byArea.unused_names.review, []);
  console.log(
    "Catalog preflight reports missing dependencies on an empty local database.",
  );
} finally {
  await db.close();
}
