import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import handler from "../../../api/admin/index";

const { from, rpc } = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock("../../../utils/supabaseClient", () => ({ supabase: { from, rpc } }));
vi.mock("resend", () => ({ Resend: class {} }));

const now = "2026-12-22T11:15:00.000Z";
const ago = (hours: number) =>
  new Date(Date.parse(now) - hours * 3_600_000).toISOString();

async function request(
  secret = "admin",
  method = "GET",
  action = "overview",
  body?: unknown,
  extra = {},
) {
  const res: any = {
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  await handler(
    {
      method,
      headers: { authorization: `Bearer ${secret}`, host: "localhost" },
      query: { action, ...extra },
      body,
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
      is(key: string, value: null) {
        data = data.filter((row) => (row[key] ?? null) === value);
        return q;
      },
      or(value: string) {
        expect(value).toBe("rewarded_at.not.is.null,dismissed_at.not.is.null");
        data = data.filter((row) => row.rewarded_at || row.dismissed_at);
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
      returns() {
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
    rpc.mockReset();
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
      feedback: {
        pending: { count: 0, offset: 0, recent: [] },
        reviewed: { count: 0, offset: 0, recent: [] },
      },
      traffic: expect.any(Object),
      guest: {
        recentStarted: { 30: 1, 60: 2, 180: 3, 360: 3 },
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
      members: {
        recentCompleted: { 30: 0, 60: 1, 180: 1, 360: 1 },
        completed: 2,
        previousCompleted: 1,
        active: 1,
        hourly,
      },
      signups: { count: 1 },
      payments: { count: 1 },
      issues: { blocking: 1 },
    });
  });

  it("shares a single paginated scan across ranges and keeps browser IDs private", async () => {
    const base = {
      source: "website",
      endpoint: "/event/site_page_view",
      visit: "private-session",
      visitor: "private-browser",
      page: "/pricing?private",
      channel: "reddit_paid",
      created_at: ago(1),
    };
    mockTables({
      api_logs: [
        base,
        { ...base, created_at: ago(0.5), page: "/" },
        {
          ...base,
          created_at: ago(0.4),
          endpoint: "/event/web_app_click",
          channel: "",
        },
        {
          ...base,
          created_at: ago(0.3),
          endpoint: "/event/web_app_view",
          source: "mobile_web",
          channel: "internal",
        },
        {
          ...base,
          created_at: ago(0.2),
          endpoint: "/event/chrome_store_click",
          source: "extension_popup",
        },
        {
          ...base,
          created_at: ago(0.2),
          occurred: ago(2),
          visitor: "old",
          visit: "old",
        },
        { ...base, created_at: ago(6.1) },
      ],
    });
    const { body } = await request();
    // Six rows inside the query window at the forced two-row page limit.
    expect(
      from.mock.calls.filter(([name]) => name === "api_logs"),
    ).toHaveLength(3);
    expect(body.traffic[30]).toMatchObject({
      views: 2,
      visitors: 1,
      app: 1,
      store: 0,
      sources: [{ label: "reddit_paid", views: 2, clicks: 1 }],
    });
    expect(body.traffic[60]).toMatchObject({ views: 3, visitors: 1 });
    expect(body.traffic[60].buckets[0]).toBe(1);
    expect(body.traffic[360]).toMatchObject({ views: 4, visitors: 2 });
    expect(JSON.stringify(body)).not.toContain("private");
  });

  it("isolates unavailable sections from confirmed zero counts", async () => {
    mockTables({}, "first_draft_attempts");
    const { body } = await request();
    expect(body.guest).toBeNull();
    expect(
      from.mock.calls.filter(([name]) => name === "api_logs"),
    ).toHaveLength(1);
    expect(body.members.completed).toBe(0);
    expect(body.payments.count).toBe(0);
    expect(JSON.stringify(body)).not.toContain("private diagnostic");
  });

  it("keeps older pending answers and redacts identifiers while bounding history", async () => {
    const reply = {
      created_at: ago(1),
      feedback:
        "Try a demo! email@example.com https://example.com +31612345678",
      locale: "nl",
      source: "guest",
    };
    mockTables({
      web_paywall_feedback: [
        { ...reply, id: "1", owner_id: "private", created_at: ago(240) },
        { ...reply, id: "2" },
        { ...reply, id: "3", rewarded_at: ago(0.5) },
        { ...reply, id: "4", dismissed_at: ago(0.5), created_at: ago(200) },
      ],
    });
    const { body } = await request();
    expect(body.feedback.pending).toMatchObject({
      count: 2,
      recent: [
        { id: "2", canGrant: false, status: "pending" },
        { id: "1", canGrant: true, status: "pending" },
      ],
    });
    expect(body.feedback.reviewed).toMatchObject({
      count: 1,
      recent: [
        { status: "granted", text: "Try a demo! [email] [url] [number]" },
      ],
    });
    expect(JSON.stringify(body)).not.toMatch(
      /private|owner_id|example.com|31612345678/,
    );
    const page = await request("admin", "GET", "feedback-page", null, {
      queue: "pending",
      offset: "1",
    });
    expect(page.body.recent).toHaveLength(1);
    expect(
      (await request("bad", "GET", "feedback-page")).status,
    ).toHaveBeenCalledWith(401);
    expect(
      (
        await request("admin", "GET", "feedback-page", null, {
          queue: "pending",
          offset: "-1",
        })
      ).status,
    ).toHaveBeenCalledWith(400);
  });

  it("accepts only validated, authorized reviews and passes no client-controlled owner or amount", async () => {
    const id = "a423926a-35a6-4bf5-8027-8ab335c71110";
    const action = "review-web-feedback";
    const input = { id, decision: "approve" };
    expect(
      (await request("bad", "POST", action, input)).status,
    ).toHaveBeenCalledWith(401);
    expect(
      (await request("admin", "GET", action, input)).status,
    ).toHaveBeenCalledWith(400);
    for (const invalid of [
      { ...input, amount: 50 },
      { ...input, id: "foo" },
      { id, decision: "grant" },
    ]) {
      expect(
        (await request("admin", "POST", action, invalid)).status,
      ).toHaveBeenCalledWith(400);
    }
    expect(rpc).not.toHaveBeenCalled();
    for (const result of [
      "granted",
      "already_granted",
      "already_dismissed",
      "unavailable",
      "missing",
      "dismissed",
    ]) {
      rpc.mockResolvedValueOnce({ data: result, error: null });
      const decision = result === "dismissed" ? "dismiss" : "approve";
      expect(
        (await request("admin", "POST", action, { id, decision })).body,
      ).toEqual({ status: result });
      expect(rpc).toHaveBeenLastCalledWith("review_web_feedback", {
        p_id: id,
        p_decision: decision,
      });
    }
    rpc.mockResolvedValueOnce({ error: "private" });
    expect(
      (await request("admin", "POST", action, input)).status,
    ).toHaveBeenCalledWith(503);
  });
  it("counts unique Reddit visitors who tried the web tool without treating drafts as clicks", async () => {
    const row = {
      source: "mobile_web",
      endpoint: "/event/first_draft_step",
      visitor: "v",
      visit: "s",
      created_at: ago(0.2),
    };
    mockTables({
      api_logs: [
        {
          ...row,
          endpoint: "/event/web_app_view",
          created_at: ago(0.3),
          channel: "reddit_paid",
        },
        { ...row, step: "requested" },
        { ...row, step: "requested" },
        { ...row, step: "ready", created_at: ago(0.1) },
        { ...row, step: "requested", visitor: "other" },
      ],
    });
    expect((await request()).body.traffic[60]).toMatchObject({
      app: 0,
      store: 0,
      views: 1,
      reddit: { visitors: 1, tried: 1, ready: 1 },
    });
  });
});
