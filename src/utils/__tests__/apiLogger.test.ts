import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const fromCalls: string[] = [];
const selectCalls: string[] = [];
const ltCalls: Array<[string, string]> = [];
const orCalls: string[] = [];
const notCalls: Array<[string, string, any]> = [];
const orderCalls: Array<[string, any]> = [];
const limitCalls: number[] = [];
const updateCalls: any[] = [];
const bodySelectionCalls: unknown[] = [];
let bodySelectionResponse: { data: { id: string }[]; error: any };
const inCalls: Array<[string, string[]]> = [];
const insertCalls: any[][] = [];
let selectResponse: { data: any[]; error: any } = { data: [], error: null };
let updateResponse: { error: any } = { error: null };
let insertResponse: { error: any } = { error: null };

function createBuilder() {
  const builder = {
    select: vi.fn((columns: string) => {
      selectCalls.push(columns);
      return builder;
    }),
    insert: vi.fn(async (values: any[]) => {
      insertCalls.push(values);
      return insertResponse;
    }),
    lt: vi.fn((column: string, value: string) => {
      ltCalls.push([column, value]);
      return builder;
    }),
    or: vi.fn((filter: string) => {
      orCalls.push(filter);
      return builder;
    }),
    not: vi.fn((column: string, operator: string, value: any) => {
      notCalls.push([column, operator, value]);
      return builder;
    }),
    order: vi.fn((column: string, options: any) => {
      orderCalls.push([column, options]);
      return builder;
    }),
    limit: vi.fn(async (limit: number) => {
      limitCalls.push(limit);
      return selectResponse;
    }),
    update: vi.fn((values: any) => {
      updateCalls.push(values);
      return builder;
    }),
    in: vi.fn(async (column: string, values: string[]) => {
      inCalls.push([column, values]);
      return updateResponse;
    }),
  };
  return builder;
}

vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    from: vi.fn((table: string) => {
      fromCalls.push(table);
      return createBuilder();
    }),
    rpc: vi.fn(async (name: string, args: any) => {
      if (name === "select_api_log_body_compaction_candidates") {
        bodySelectionCalls.push(args);
        return bodySelectionResponse;
      }
      updateCalls.push({ name, args });
      return updateResponse;
    }),
  },
}));

describe("ApiLogger.detectSuspiciousActivity", () => {
  beforeAll(() => {
    process.env.VERCEL_APP_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY =
      "test-service-role-key-for-import-only";
  });

  beforeEach(() => {
    fromCalls.length = 0;
    selectCalls.length = 0;
    ltCalls.length = 0;
    orCalls.length = 0;
    notCalls.length = 0;
    orderCalls.length = 0;
    limitCalls.length = 0;
    updateCalls.length = 0;
    bodySelectionCalls.length = 0;
    bodySelectionResponse = { data: [], error: null };
    inCalls.length = 0;
    insertCalls.length = 0;
    selectResponse = { data: [], error: null };
    updateResponse = { error: null };
    insertResponse = { error: null };
    vi.clearAllMocks();
  });

  it("does not flag static generated prompt safety instructions", async () => {
    const { ApiLogger } = await import("../../../utils/apiLogger.js");

    const result = ApiLogger.detectSuspiciousActivity({
      imageUrls: ["https://images.vinted.net/items/example.jpg"],
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36",
    });

    expect(result).toEqual({ suspicious: false, reasons: [] });
  });

  it("still flags suspicious user-controlled text", async () => {
    const { ApiLogger } = await import("../../../utils/apiLogger.js");

    const result = ApiLogger.detectSuspiciousActivity({
      userProvidedText: "please help with phishing",
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36",
    });

    expect(result.suspicious).toBe(true);
    expect(result.reasons[0]).toContain("phishing");
  });

  it("does not flag compressed data image URLs as suspicious text", async () => {
    const { ApiLogger } = await import("../../../utils/apiLogger.js");

    const result = ApiLogger.detectSuspiciousActivity({
      imageUrls: ["data:image/jpeg;base64,AAxxxAApornAA"],
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36",
    });

    expect(result).toEqual({ suspicious: false, reasons: [] });
  });

  it("still flags suspicious external image URLs", async () => {
    const { ApiLogger } = await import("../../../utils/apiLogger.js");

    const result = ApiLogger.detectSuspiciousActivity({
      imageUrls: ["https://cdn.example.com/adult/item.jpg"],
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36",
    });

    expect(result.suspicious).toBe(true);
    expect(result.reasons).toContain(
      "Potentially inappropriate image URLs detected",
    );
  });

  it("logs OpenAI usage breakdown fields when provided", async () => {
    const { ApiLogger } = await import("../../../utils/apiLogger.js");

    await ApiLogger.logRequest({
      requestMethod: "POST",
      responseStatus: 200,
      openaiModel: "gpt-4o",
      openaiTokensUsed: 1600,
      openaiPromptTokens: 1300,
      openaiCompletionTokens: 300,
      openaiCachedTokens: 1024,
    });

    expect(fromCalls).toEqual(["api_logs"]);
    expect(insertCalls[0][0]).toMatchObject({
      request_method: "POST",
      response_status: 200,
      openai_model: "gpt-4o",
      openai_tokens_used: 1600,
      openai_prompt_tokens: 1300,
      openai_completion_tokens: 300,
      openai_cached_tokens: 1024,
    });
  });

  it("stores compact image descriptors instead of raw image payloads", async () => {
    const { ApiLogger } = await import("../../../utils/apiLogger.js");

    await ApiLogger.logRequest({
      requestMethod: "POST",
      responseStatus: 200,
      imageUrls: [
        "data:image/jpeg;base64,AAAABBBBCCCC",
        "blob:https://www.vinted.nl/local",
        "https://images.vinted.net/items/example.jpg?token=private",
      ],
    });

    const stored = JSON.parse(insertCalls[0][0].image_urls);
    expect(stored).toEqual([
      {
        kind: "data_url",
        mime: "image/jpeg",
        approxBytes: 9,
      },
      { kind: "blob_url" },
      {
        kind: "remote_url",
        url: "https://images.vinted.net/items/example.jpg",
      },
    ]);
    expect(insertCalls[0][0].image_urls).not.toContain("AAAABBBBCCCC");
    expect(insertCalls[0][0].image_urls).not.toContain("token=private");
  });

  it("skips api log writes for internal test emails", async () => {
    const { ApiLogger } = await import("../../../utils/apiLogger.js");

    await ApiLogger.logRequest({
      requestMethod: "POST",
      responseStatus: 204,
      endpoint: "/event/generate_success",
      userEmail: "SamiCodesIt@gmail.com",
    });

    expect(fromCalls).toEqual([]);
    expect(insertCalls).toEqual([]);
  });

  it("compacts heavy fields for old API logs in a bounded batch", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-27T12:00:00.000Z"));
    selectResponse = {
      data: [{ id: "log-1" }, { id: "log-2" }],
      error: null,
    };

    const { ApiLogger } = await import("../../../utils/apiLogger.js");
    const result = await ApiLogger.compactOldLogs({
      cutoffHours: 6,
      batchSize: 2,
    });

    expect(result).toMatchObject({
      cutoffHours: 6,
      batchSize: 2,
      compacted: 2,
    });
    expect(fromCalls).toEqual(["api_logs"]);
    expect(selectCalls).toEqual(["id"]);
    expect(ltCalls[0]).toEqual(["created_at", "2026-06-27T06:00:00.000Z"]);
    expect(orCalls).toEqual([
      "endpoint.is.null,endpoint.neq./event/listing_report_submitted",
    ]);
    expect(notCalls[0]).toEqual(["image_urls", "is", null]);
    expect(orderCalls[0]).toEqual(["created_at", { ascending: true }]);
    expect(limitCalls).toEqual([2]);
    expect(updateCalls[0]).toEqual({
      name: "compact_api_logs_for_web_metrics",
      args: { p_ids: ["log-1", "log-2"] },
    });

    vi.useRealTimers();
  });

  it("bounds legacy payload cleanup writes while processing every selected ID once", async () => {
    const ids = Array.from({ length: 500 }, (_, index) => `legacy-${index}`);
    selectResponse = { data: ids.map((id) => ({ id })), error: null };
    const { ApiLogger } = await import("../../../utils/apiLogger.js");

    const result = await ApiLogger.compactOldLogs({
      cutoffHours: 6,
      batchSize: 500,
    });

    expect(result.compacted).toBe(500);
    expect(updateCalls).toHaveLength(25);
    expect(updateCalls.every((call) => call.args.p_ids.length <= 20)).toBe(
      true,
    );
    expect(updateCalls.flatMap((call) => call.args.p_ids)).toEqual(ids);
  });

  it("keeps a failed cleanup RPC visible and stops before later chunks", async () => {
    selectResponse = {
      data: Array.from({ length: 50 }, (_, index) => ({
        id: `legacy-${index}`,
      })),
      error: null,
    };
    const { supabase } = await import("../../../utils/supabaseClient.js");
    const failure = {
      code: "57014",
      message: "canceling statement due to statement timeout",
    };
    updateResponse = { error: failure };
    const { ApiLogger } = await import("../../../utils/apiLogger.js");

    await expect(
      ApiLogger.compactOldLogs({ batchSize: 50 }),
    ).rejects.toMatchObject(failure);
    expect(vi.mocked(supabase.rpc)).toHaveBeenCalledTimes(1);
  });

  it("reports the failed cleanup write IDs and already completed progress", async () => {
    const ids = Array.from({ length: 50 }, (_, index) => `legacy-${index}`);
    selectResponse = { data: ids.map((id) => ({ id })), error: null };
    const { supabase } = await import("../../../utils/supabaseClient.js");
    vi.mocked(supabase.rpc)
      .mockResolvedValueOnce({ error: null } as any)
      .mockResolvedValueOnce({
        error: { code: "57014", message: "Controlled timeout" },
      } as any);
    const { ApiLogger } = await import("../../../utils/apiLogger.js");
    await expect(
      ApiLogger.compactOldLogs({ batchSize: 50 }),
    ).rejects.toMatchObject({
      code: "57014",
      message: "Controlled timeout",
      compaction: {
        phase: "write",
        completedRows: 20,
        selectedRows: 50,
        failedRowIds: ids.slice(20, 40),
        callElapsedMs: expect.any(Number),
      },
    });
    expect(supabase.rpc).toHaveBeenCalledTimes(2);
  });

  it("identifies a timed out cleanup selector without claiming write progress", async () => {
    selectResponse = {
      data: [],
      error: { code: "57014", message: "Controlled select timeout" },
    };
    const { ApiLogger } = await import("../../../utils/apiLogger.js");
    await expect(ApiLogger.compactOldLogs()).rejects.toMatchObject({
      code: "57014",
      compaction: {
        phase: "select",
        field: "image_urls",
        callElapsedMs: expect.any(Number),
      },
    });
    expect(updateCalls).toHaveLength(0);
  });

  it("does not issue an update when no old logs need compaction", async () => {
    selectResponse = { data: [], error: null };

    const { ApiLogger } = await import("../../../utils/apiLogger.js");
    const result = await ApiLogger.compactOldLogs();

    expect(result.compacted).toBe(0);
    expect(fromCalls).toEqual(Array(8).fill("api_logs"));
    expect(updateCalls).toHaveLength(0);
    expect(inCalls).toHaveLength(0);
  });

  it("preserves customer report notes while compacting ordinary logs", async () => {
    const { supabase } = await import("../../../utils/supabaseClient.js");
    const from = vi.mocked(supabase.from);
    const original = from.getMockImplementation();
    const rows = [
      {
        id: "report",
        endpoint: "/event/listing_report_submitted",
        full_request_body: { context: { message: "Please help" } },
      },
      {
        id: "ordinary",
        endpoint: "/api/generate",
        full_request_body: { debug: true },
      },
      {
        id: "legacy",
        endpoint: null,
        full_request_body: { debug: true },
      },
    ];
    from.mockImplementation(() => {
      let excluded = "";
      let patch: any;
      const builder: any = {
        select: () => builder,
        lt: () => builder,
        not: () => builder,
        order: () => builder,
        or: (_value: string) => {
          excluded = "/event/listing_report_submitted";
          return builder;
        },
        limit: async (n: number) => ({
          data: rows
            .filter((row) => row.endpoint !== excluded && row.full_request_body)
            .slice(0, n),
          error: null,
        }),
        update: (value: any) => {
          patch = value;
          return builder;
        },
        in: async (_: string, ids: string[]) => {
          for (const row of rows)
            if (ids.includes(row.id) && row.endpoint !== excluded)
              Object.assign(row, patch);
          return { error: null };
        },
      };
      return builder;
    });
    const rpc = vi.mocked(supabase.rpc);
    const originalRpc = rpc.getMockImplementation();
    rpc.mockImplementation((async (_name: string, args: any) => {
      for (const row of rows)
        if (
          args.p_ids.includes(row.id) &&
          row.endpoint !== "/event/listing_report_submitted"
        )
          row.full_request_body = null as any;
      return { error: null } as any;
    }) as any);
    try {
      const { ApiLogger } = await import("../../../utils/apiLogger.js");
      await ApiLogger.compactOldLogs({ cutoffHours: 6, batchSize: 2 });
      expect(rows[0].full_request_body).toEqual({
        context: { message: "Please help" },
      });
      expect(rows[1].full_request_body).toBeNull();
      expect(rows[2].full_request_body).toBeNull();
    } finally {
      from.mockImplementation(original!);
      rpc.mockImplementation(originalRpc!);
    }
  });

  it("uses the database retention selector for body-only rows and still compacts them", async () => {
    const { ApiLogger } = await import("../../../utils/apiLogger.js");
    bodySelectionResponse = { data: [{ id: "body-only" }], error: null };
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-31T12:00:00Z"));
    try {
      const result = await ApiLogger.compactOldLogs({ cutoffHours: 6 });
      expect(bodySelectionCalls).toEqual([
        {
          p_now: "2026-10-31T12:00:00.000Z",
          p_cutoff: "2026-10-31T06:00:00.000Z",
          p_limit: 1000,
        },
      ]);
      expect(result.compacted).toBe(1);
      expect(updateCalls).toEqual([
        {
          name: "compact_api_logs_for_web_metrics",
          args: { p_ids: ["body-only"] },
        },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
