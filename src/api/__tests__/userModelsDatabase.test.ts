import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
let db: PGlite;
const owner = randomUUID();
const input = {
  preferences: {
    gender: "female",
    hair: "brown",
    heightCm: 170,
    build: "average",
    skinTone: "tone_3",
  },
  seed: "seed",
  scene: {},
  fingerprint: "hash",
  promptVersion: 1,
  catalogVersion: 1,
};
async function mutate(
  action: string,
  value: object = {},
  user = owner,
): Promise<any> {
  return (
    await db.query<any>("SELECT user_model_mutate($1,$2,$3::jsonb) result", [
      user,
      action,
      JSON.stringify(value),
    ])
  ).rows[0].result;
}
beforeAll(async () => {
  db = new PGlite();
  await db.exec(
    "CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY); CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);",
  );
  await db.query("INSERT INTO auth.users VALUES ($1)", [owner]);
  await db.exec(readFileSync("migrations/2026-11-01_user_models.sql", "utf8"));
}, 30000);
afterAll(async () => {
  await db?.close();
});
it("keeps a single private guest model through sign-in, paid wallet recovery and expiry", async () => {
  await db.exec(`
 CREATE TABLE profiles(id uuid PRIMARY KEY,account_status text DEFAULT 'active');
 CREATE TABLE system_settings(key text,value text);
 CREATE TABLE daily_stats(date text PRIMARY KEY,total_api_calls int,estimated_cost numeric,created_at timestamptz,updated_at timestamptz);
 CREATE TABLE guest_checkouts(device_owner uuid, claimed_by uuid,claimed_at timestamptz,paid_at timestamptz,released_at timestamptz);
 CREATE TABLE listing_photo_jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,model_id uuid,kind text,fingerprint text,UNIQUE(model_id,kind,fingerprint));
 CREATE TABLE listing_photo_attempts(user_id uuid,job_id uuid);
 CREATE FUNCTION listing_photo_daily_cost() RETURNS numeric LANGUAGE SQL AS 'SELECT 0::numeric';
 `);
  await db.exec(
    readFileSync("migrations/20261224003238_guest_personal_model.sql", "utf8"),
  );
  const device = randomUUID(),
    other = randomUUID(),
    account = randomUUID();
  for (const id of [device, other, account]) {
    await db.query("INSERT INTO auth.users VALUES ($1)", [id]);
    await db.query("INSERT INTO profiles(id) VALUES ($1)", [id]);
  }
  async function step(
    action: string,
    params: object = {},
    digest = "b".repeat(64),
  ) {
    return (
      await db.query<any>("SELECT guest_model_step($1,$2,$3::jsonb) result", [
        digest,
        action,
        JSON.stringify(params),
      ])
    ).rows[0].result;
  }
  await db.exec("SET ROLE anon");
  await expect(step("get")).rejects.toThrow(/permission denied/);
  await db.exec("RESET ROLE");
  const create = { recipe: input, ip: "a".repeat(64), cap: 5 };
  const queued = await step("create", create);
  expect(await step("create", create)).toEqual(queued);
  expect(await step("create", create, "c".repeat(64))).toBeNull();
  expect(await step("get", {}, "d".repeat(64))).toBeNull();
  const operationId = queued.operationId;
  const claimed = await step("claim", { operationId });
  expect(await step("claim", { operationId })).toBeNull();
  expect(await step("finish", { operationId, lease: randomUUID() })).toBeNull();
  expect(
    (await step("fail", { operationId, lease: claimed.lease_token })).state,
  ).toBe("queued");
  const final = await step("claim", { operationId });
  expect(
    (await step("finish", { operationId, lease: final.lease_token })).state,
  ).toBe("ready");
  const image = (await step("get")).key;
  await step("enable", { enabled: false });
  await step("link", { owner: device });
  expect(await step("get")).toBeNull();
  expect(await step("link", { owner: other })).toBeNull();
  expect((await mutate("get", {}, other)).model).toBeNull();
  expect(await mutate("get", {}, device)).toMatchObject({
    enabled: false,
    model: { object_key: image, preferences: input.preferences },
  });
  expect(await step("recover", { owner: account })).toBeNull();
  await db.query(
    "INSERT INTO listing_photo_jobs(user_id,model_id,kind,fingerprint) VALUES ($1,$2,'listing','same'),($1,$2,'rear','rear-v1')",
    [device, final.id],
  );
  await db.exec(
    "INSERT INTO listing_photo_attempts SELECT user_id,id FROM listing_photo_jobs WHERE kind='rear'",
  );
  await db.query(
    "INSERT INTO guest_checkouts VALUES ($1,$2,now(),now(),null)",
    [device, account],
  );
  await step("recover", { owner: account });
  expect(
    (await db.query("SELECT user_id FROM listing_photo_attempts")).rows,
  ).toEqual([{ user_id: account }]);
  await db.query(
    "INSERT INTO listing_photo_jobs(user_id,model_id,kind,fingerprint) VALUES ($1,$2,'listing','same')",
    [account, final.id],
  );
  expect(
    (
      await db.query(
        "SELECT user_id FROM listing_photo_jobs WHERE fingerprint='same'",
      )
    ).rows,
  ).toEqual([{ user_id: account }]);
  expect((await mutate("get", {}, account)).model.object_key).toBe(image);
  expect((await mutate("get", {}, device)).model).toBeNull();
  for (const [index, id] of [account, other].entries()) {
    const alt = (index + 4).toString().repeat(64);
    const next = await step("create", { ...create, ip: alt }, alt);
    const op = { operationId: next.operationId };
    const job = await step("claim", op, alt);
    await step("link", { owner: id }, alt);
    expect(await step("get", {}, alt)).toBeNull();
    expect(await step("link", { owner: device }, alt)).toBeNull();
    await step("finish", { ...op, lease: job.lease_token }, alt);
    expect((await mutate("get", {}, id)).model.object_key).toBe(
      index === 0 ? image : job.id + "/" + next.operationId + "/1.jpg",
    );
  }
  await db.exec("UPDATE guest_models SET created_at=now()-interval '25 hours'");
  await step("expire");
  expect((await db.query("SELECT * FROM guest_models")).rows).toHaveLength(0);
  expect(
    (
      await db.query(
        "SELECT * FROM user_model_attempts WHERE status='expired' AND cleanup_after IS NOT NULL",
      )
    ).rows,
  ).toHaveLength(2);
  expect(
    (
      await db.query(
        "SELECT * FROM user_model_attempts WHERE object_key=$1 AND cleanup_after IS NULL",
        [image],
      )
    ).rows,
  ).toHaveLength(1);
  expect(
    (await db.query("SELECT total_api_calls FROM daily_stats")).rows[0],
  ).toMatchObject({ total_api_calls: 3 });
});
describe("account model lifecycle in Postgres", () => {
  it("does not expose private model tables or mutation RPCs to browser roles", async () => {
    await db.exec("SET ROLE authenticated");
    await expect(db.query("SELECT * FROM user_models")).rejects.toThrow(
      /permission denied/,
    );
    await expect(mutate("create", input)).rejects.toThrow(/permission denied/);
    await db.exec("RESET ROLE");
  });
  it("ends overdue operations and caps repeated paid failures across operations", async () => {
    const user = randomUUID();
    await db.query("INSERT INTO auth.users VALUES ($1)", [user]);
    let model = await mutate("create", input, user);
    for (let operation = 0; operation < 3; operation++) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const job = await mutate(
          "claim",
          { operationId: model.operation_id },
          user,
        );
        expect(job).not.toBeNull();
        model = await mutate(
          "fail",
          {
            operationId: model.operation_id,
            lease: job.lease_token,
            errorCode: "provider_failed",
          },
          user,
        );
      }
      expect(model.state).toBe("failed");
      await db.query(
        "UPDATE user_models SET updated_at=now()-interval '31 seconds' WHERE user_id=$1",
        [user],
      );
      if (operation < 2) model = await mutate("retry", {}, user);
    }
    await expect(mutate("retry", {}, user)).rejects.toThrow(
      /model_retry_limit/,
    );
    expect((await mutate("get", {}, user)).model.total_attempts).toBe(6);
    const overdue = randomUUID();
    await db.query("INSERT INTO auth.users VALUES ($1)", [overdue]);
    const queued = await mutate("create", input, overdue);
    await db.query(
      "UPDATE user_models SET operation_deadline=now()-interval '1 second' WHERE user_id=$1",
      [overdue],
    );
    expect(
      await mutate("claim", { operationId: queued.operation_id }, overdue),
    ).toBeNull();
    expect((await mutate("get", {}, overdue)).model.state).toBe("failed");
  });
  it("claims a shared invitation once", async () => {
    expect((await mutate("invite")).claimed).toBe(true);
    expect((await mutate("invite")).claimed).toBe(false);
    await mutate("dismiss");
  });
  it("serializes creation, fences workers and keeps ready models immutable", async () => {
    const [a, b] = await Promise.all([
      mutate("create", input),
      mutate("create", { ...input, seed: "other" }),
    ]);
    expect(a.id).toBe(b.id);
    expect(a.seed).toBe("seed");
    const job = await mutate("claim", { operationId: a.operation_id });
    expect(job.attempt_count).toBe(1);
    expect(await mutate("claim", { operationId: a.operation_id })).toBeNull();
    expect(
      await mutate("finish", {
        operationId: a.operation_id,
        lease: randomUUID(),
      }),
    ).toBeNull();
    await mutate("fail", {
      operationId: a.operation_id,
      lease: job.lease_token,
      errorCode: "quality_failed",
      metrics: { durationMs: 123 },
    });
    const retry = await mutate("claim", { operationId: a.operation_id });
    expect(retry.attempt_count).toBe(2);
    expect(retry.scene).toEqual(job.scene);
    expect(
      await mutate("finish", {
        operationId: a.operation_id,
        lease: job.lease_token,
      }),
    ).toBeNull();
    const ready = await mutate("finish", {
      operationId: a.operation_id,
      lease: retry.lease_token,
      metrics: { estimatedCostUsd: 0.014 },
    });
    expect(ready.state).toBe("ready");
    expect(ready.object_key).toContain("/2.jpg");
    expect((await mutate("create", { ...input, seed: "changed" })).seed).toBe(
      "seed",
    );
    expect((await mutate("retry")).operation_id).toBe(a.operation_id);
    await mutate("enable", { enabled: false });
    expect((await mutate("get")).model.object_key).toBe(ready.object_key);
    expect((await mutate("get")).enabled).toBe(false);
  });
  it("bounds lost workers and failed retries; deletion fences all outstanding writes", async () => {
    const user = randomUUID();
    await db.query("INSERT INTO auth.users VALUES ($1)", [user]);
    const model = await mutate("create", input, user);
    const job = await mutate(
      "claim",
      { operationId: model.operation_id },
      user,
    );
    await db.query(
      "UPDATE user_models SET lease_until=now()-interval '1 second' WHERE user_id=$1",
      [user],
    );
    const recovered = await mutate(
      "claim",
      { operationId: model.operation_id },
      user,
    );
    expect(recovered.attempt_count).toBe(2);
    expect(
      await mutate(
        "finish",
        { operationId: model.operation_id, lease: job.lease_token },
        user,
      ),
    ).toBeNull();
    await mutate(
      "fail",
      {
        operationId: model.operation_id,
        lease: recovered.lease_token,
        errorCode: "provider_failed",
      },
      user,
    );
    expect((await mutate("get", {}, user)).model.state).toBe("failed");
    await mutate("erase", {}, user);
    await expect(mutate("retry", {}, user)).rejects.toThrow(/model_erasing/);
    expect(
      await mutate(
        "finish",
        { operationId: model.operation_id, lease: recovered.lease_token },
        user,
      ),
    ).toBeNull();
    await db.query("DELETE FROM auth.users WHERE id=$1", [user]);
    expect(
      (
        await db.query<any>(
          "SELECT user_id FROM user_model_attempts WHERE operation_id=$1",
          [model.operation_id],
        )
      ).rows.every((r) => r.user_id === null),
    ).toBe(true);
  });
});
