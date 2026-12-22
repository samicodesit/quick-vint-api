import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import handler from "../../../api/admin/index";

const { from } = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("../../../utils/supabaseClient", () => ({ supabase: { from } }));
vi.mock("resend", () => ({ Resend: class {} }));

const now = "2026-12-22T11:15:00.000Z";
const ago = (hours: number) =>
  new Date(Date.parse(now) - hours * 3_600_000).toISOString();

async function request(secret = "admin", method = "GET") {
  const res: any = {
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  await handler(
    {
      method,
      headers: { authorization: `Bearer ${secret}`, host: "localhost" },
      query: { action: "overview" },
    } as any,
    res,
  );
  return { ...res, body: res.json.mock.calls[0][0] };
}

type Row = Record<string, string>;
function mockTables(tables: Record<string, Row[]>, broken = "") {
  from.mockImplementation((table: string) => {
    let data = [...(tables[table] || [])];
    let offset = 0;
    let head = false;
    const q = {
      select(_: string, options: { head?: boolean }) {
        head = !!options.head;
        return q;
      },
      gte(key: string, value: string) {
        data = data.filter((row) => row[key] >= value);
        return q;
      },
      lt(key: string, value: string) {
        data = data.filter((row) => row[key] < value);
        return q;
      },
      eq(key: string, value: string) {
        data = data.filter((row) => row[key] === value);
        return q;
      },
      in(key: string, values: string[]) {
        data = data.filter((row) => values.includes(row[key]));
        return q;
      },
      order(key: string, options?: { ascending: boolean }) {
        if (options?.ascending === false)
          data.sort((a, b) => b[key].localeCompare(a[key]));
        return q;
      },
      range(start: number) {
        offset = start;
        return q;
      },
      then(resolve: (result: unknown) => void) {
        // Simulate a server page limit lower than the requested range.
        resolve({
          data: head ? null : data.slice(offset, offset + 2),
          count: data.length,
          error: table === broken ? { message: "private diagnostic" } : null,
        });
      },
    };
    return q;
  });
}

describe("GET admin overview", () => {
  beforeEach(() => {
    from.mockReset();
    vi.stubEnv("ADMIN_SECRET", "admin");
    vi.useFakeTimers();
    vi.setSystemTime(new Date(now));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("only accepts authenticated GETs even on localhost", async () => {
    expect((await request("bad")).status).toHaveBeenCalledWith(401);
    expect((await request("admin", "POST")).status).toHaveBeenCalledWith(400);
    expect(from).not.toHaveBeenCalled();
  });

  it("counts paged results across UTC boundaries without exposing identifiers", async () => {
    mockTables({
      first_draft_attempts: [
        { started: ago(48), state: "claimed" },
        { started: ago(24), state: "complete" },
        { started: ago(0.5), state: "claimed", receipt: "private" },
        { started: ago(1), state: "pending" },
        { started: ago(2), state: "failed" },
        { started: ago(25), state: "failed" },
        { started: ago(49), state: "complete" },
        { started: now, state: "pending" },
      ],
      generation_reservations: [
        { created_at: ago(47), user_id: "private1", status: "committed" },
        { created_at: ago(24), user_id: "private2", status: "committed" },
        { created_at: ago(1), user_id: "private2", status: "committed" },
        { created_at: ago(2), user_id: "private3", status: "refunded" },
      ],
      profiles: [{ created_at: ago(24) }, { created_at: ago(48) }],
      guest_checkouts: [{ paid_at: ago(4) }, { created_at: ago(3) }],
      incident_groups: [
        { last_seen: ago(3), severity: "blocking", status: "acknowledged" },
        { last_seen: ago(4), severity: "blocking", status: "resolved" },
        { last_seen: ago(2), severity: "warning", status: "open" },
        { last_seen: ago(25), severity: "blocking", status: "open" },
      ],
    });
    const res = await request();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "private, no-store",
    );
    const hourly = [1, ...Array(22).fill(0), 1];
    expect(res.body).toEqual({
      asOf: now,
      guest: {
        started: 4,
        previousStarted: 2,
        completed: 2,
        previousCompleted: 1,
        claimed: 1,
        pending: 1,
        failed: 1,
        hourly,
        recent: [
          { at: ago(0.5), state: "claimed" },
          { at: ago(1), state: "pending" },
          { at: ago(2), state: "failed" },
          { at: ago(24), state: "complete" },
        ],
      },
      members: { completed: 2, previousCompleted: 1, active: 1, hourly },
      signups: { count: 1 },
      payments: { count: 1 },
      issues: { blocking: 1 },
    });
  });

  it("isolates unavailable sections from confirmed zero counts", async () => {
    mockTables({}, "first_draft_attempts");
    const { body } = await request();
    expect(body.guest).toBeNull();
    expect(body.members.completed).toBe(0);
    expect(body.payments.count).toBe(0);
    expect(JSON.stringify(body)).not.toContain("private diagnostic");
  });
});
