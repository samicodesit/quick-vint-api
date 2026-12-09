import { describe, expect, it, vi } from "vitest";

const { selections, query, profileQuery } = vi.hoisted(() => {
  const selections: any[] = [];
  const query: any = {};
  for (const method of [
    "order",
    "range",
    "eq",
    "gte",
    "lte",
    "or",
    "like",
    "neq",
    "not",
  ])
    query[method] = vi.fn(() => query);
  query.select = vi.fn((_columns, options) => {
    selections.push(options);
    query.result = options?.head
      ? { count: options.count === "exact" ? 127 : 1, error: null }
      : {
          data: Array.from({ length: 51 }, (_, i) => ({
            id: `log-${i}`,
            endpoint: "/event/telemetry_queue_dropped",
            ...(i === 0
              ? {
                  openai_model: "gpt-6.1-sol",
                  openai_prompt_tokens: 1000,
                  openai_completion_tokens: 200,
                  openai_billing: { serviceTier: "fast", cacheWriteTokens: 0 },
                }
              : {}),
          })),
          error: null,
        };
    return query;
  });
  query.then = (resolve: any) => Promise.resolve(query.result).then(resolve);
  query.range.mockImplementation((start: number, end: number) => {
    if (query.result?.data)
      query.result.data = query.result.data.slice(0, end - start + 1);
    return query;
  });
  const profileQuery: any = {};
  for (const method of ["select", "eq", "ilike", "limit"])
    profileQuery[method] = vi.fn(() => profileQuery);
  profileQuery.maybeSingle = vi.fn(async () => ({
    data: { id: "550e8400-e29b-41d4-a716-446655440000" },
    error: null,
  }));
  return { selections, query, profileQuery };
});
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    from: vi.fn((table) => (table === "profiles" ? profileQuery : query)),
  },
}));
vi.mock("resend", () => ({
  Resend: vi.fn(function () {
    return {};
  }),
}));
import handler from "../../../api/admin/index.js";
import { supabase } from "../../../utils/supabaseClient.js";

describe("admin log pagination", () => {
  it("filters routine restoration before pagination and applies the same rule to counts", async () => {
    vi.clearAllMocks();
    process.env.ADMIN_SECRET = "secret";
    const res: any = {
      status() {
        return this;
      },
      json(body: any) {
        this.body = body;
        return this;
      },
    };
    await handler(
      {
        method: "GET",
        headers: { authorization: "Bearer secret" },
        query: { action: "view-logs", log_type: "all", activity_only: "true" },
      } as any,
      res,
    );
    const filters = query.or.mock.calls.map(([filter]: any[]) => filter);
    expect(filters).toHaveLength(2);
    expect(filters[0]).toBe(filters[1]);
    expect(filters[0]).toContain("endpoint.neq./event/session_restored");
    expect(filters[0]).toContain("endpoint.neq./event/listing_tools_ready");
    expect(filters[0]).toContain("endpoint.neq./event/web_app_view");
    expect(filters[0]).toContain(
      "or(endpoint.neq./event/model_view_opened,full_request_body->context->>target.eq.preview)",
    );
    expect(filters[0]).toContain(
      "full_request_body->context->>method.neq.session",
    );
    expect(filters[0]).toContain("response_status.gte.400");
    expect(filters[0]).toContain("suspicious_activity.eq.true");
    expect(res.body.pagination.total).toBe(127);
  });

  it.each([
    {
      activity_only: "true",
      status_filter: "all",
      field: "auth_warning_resolved",
      value: false,
    },
    {
      activity_only: "true",
      status_filter: "sign_in_required",
      field: "auth_sign_in_required",
      value: true,
    },
  ])(
    "applies the auth summary filter to the rows and their count",
    async ({ field, value, ...filters }) => {
      vi.clearAllMocks();
      process.env.ADMIN_SECRET = "secret";
      const res: any = {
        status() {
          return this;
        },
        json(body: any) {
          this.body = body;
          return this;
        },
      };
      await handler(
        {
          method: "GET",
          headers: { authorization: "Bearer secret" },
          query: {
            action: "view-logs",
            log_type: "all",
            auth_summary: "true",
            ...(filters.status_filter === "all" ? { user_id: "owner-id" } : {}),
            ...filters,
          },
        } as any,
        res,
      );
      expect(supabase.from).toHaveBeenCalledWith("admin_log_activity");
      expect(
        query.eq.mock.calls.filter(([key]: any[]) => key === field),
      ).toEqual([
        [field, value],
        [field, value],
      ]);
      expect(res.body.pagination.total).toBe(127);
    },
  );

  it("uses a next-page lookahead for unscoped auth activity without counting history", async () => {
    vi.clearAllMocks();
    process.env.ADMIN_SECRET = "secret";
    const res: any = {
      status() {
        return this;
      },
      json(body: any) {
        this.body = body;
        return this;
      },
    };
    await handler(
      {
        method: "GET",
        headers: { authorization: "Bearer secret" },
        query: {
          action: "view-logs",
          log_type: "all",
          auth_summary: "true",
          activity_only: "true",
        },
      } as any,
      res,
    );
    expect(query.range).toHaveBeenCalledWith(0, 50);
    expect(
      query.select.mock.calls.some(([, options]: any[]) => options?.head),
    ).toBe(false);
    expect(res.body.logs).toHaveLength(50);
    expect(res.body.pagination).toMatchObject({ total: null, hasMore: true });
  });

  it("leaves the raw forensic stream available to background review and monitoring", async () => {
    vi.clearAllMocks();
    process.env.ADMIN_SECRET = "secret";
    const res: any = {
      status() {
        return this;
      },
      json(body: any) {
        this.body = body;
        return this;
      },
    };
    await handler(
      {
        method: "GET",
        headers: { authorization: "Bearer secret" },
        query: { action: "view-logs", log_type: "all" },
      } as any,
      res,
    );
    expect(query.or).not.toHaveBeenCalled();
    expect(res.body.logs).toHaveLength(50);
  });
  it("keeps later forensic records reachable when a planned count underestimates the result", async () => {
    process.env.ADMIN_SECRET = "secret";
    selections.length = 0;
    const res: any = {
      body: null,
      status() {
        return this;
      },
      json(body: any) {
        this.body = body;
        return this;
      },
    };
    await handler(
      {
        method: "GET",
        headers: { authorization: "Bearer secret" },
        query: {
          action: "view-logs",
          log_type: "all",
          page: "1",
          limit: "50",
        },
      } as any,
      res,
    );
    expect(res.body.logs).toHaveLength(50);
    expect(res.body.logs[0].openai_estimated_cost_usd).toBeCloseTo(0.008, 8);
    expect(res.body.pagination).toEqual({
      page: 1,
      limit: 50,
      total: 127,
      totalPages: 3,
    });
    expect(selections).toContainEqual({ count: "exact", head: true });
    const listColumns = query.select.mock.calls.find(
      (call: any[]) => !call[1]?.head,
    )?.[0];
    expect(listColumns).toContain("image_count:full_request_body->imageCount");
    expect(listColumns).toContain(
      "event_analytics_client_id:full_request_body->context->analyticsClientId",
    );
    expect(listColumns).toContain(
      "event_status:full_request_body->context->status",
    );
    expect(listColumns).not.toMatch(/(?:^|, )full_request_body(?:,|$)/);
  });
  it("keeps search usable without a whole-table count and proves the next page with one extra row", async () => {
    process.env.ADMIN_SECRET = "secret";
    selections.length = 0;
    const res: any = {
      body: null,
      status() {
        return this;
      },
      json(body: any) {
        this.body = body;
        return this;
      },
    };
    await handler(
      {
        method: "GET",
        headers: { authorization: "Bearer secret" },
        query: {
          action: "view-logs",
          log_type: "all",
          search: "web_app_view",
          limit: "50",
        },
      } as any,
      res,
    );
    expect(res.body.logs).toHaveLength(50);
    expect(res.body.pagination).toMatchObject({
      page: 1,
      limit: 50,
      total: null,
      totalPages: null,
      hasMore: true,
    });
    expect(selections.some((option) => option?.head)).toBe(false);
    expect(query.or.mock.calls.at(-1)?.[0]).toBe(
      "endpoint.eq./event/web_app_view",
    );
  });
  it.each(["seller@example.invalid", "550e8400-e29b-41d4-a716-446655440000"])(
    "uses the existing user-id index for account search %s without cutting historical results",
    async (search) => {
      vi.clearAllMocks();
      process.env.ADMIN_SECRET = "secret";
      const res: any = {
        body: null,
        status() {
          return this;
        },
        json(body: any) {
          this.body = body;
          return this;
        },
      };
      await handler(
        {
          method: "GET",
          headers: { authorization: "Bearer secret" },
          query: { action: "view-logs", log_type: "all", search },
        } as any,
        res,
      );
      expect(res.body.logs).toHaveLength(50);
      expect(query.eq).toHaveBeenCalledWith(
        "user_id",
        "550e8400-e29b-41d4-a716-446655440000",
      );
      expect(query.or).not.toHaveBeenCalled();
      expect(query.gte).not.toHaveBeenCalled();
      expect(res.body.pagination.searchWindowDays).toBeUndefined();
    },
  );
});
