import { describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({
  list: vi.fn(),
  download: vi.fn(),
  createSignedUrl: vi.fn(),
  createSignedUrls: vi.fn(),
}));
const alerts = vi.hoisted(() => ({ report: vi.fn() }));
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: { storage: { from: () => storage } },
}));
vi.mock("../../../utils/incidents/service", () => ({
  continueIncidentWork: vi.fn(),
}));
vi.mock("../../../utils/criticalEndpointAlert", () => ({
  reportCriticalEndpointFailure: alerts.report,
}));
import handler from "../../../api/phone-upload";

describe("legacy upload listing signing pressure", () => {
  it("preserves a per-photo provider rejection for incident tracing", async () => {
    storage.list.mockResolvedValue({
      data: [{ name: "000000-upload.jpg" }],
      error: null,
    });
    storage.createSignedUrls.mockResolvedValue({
      data: [
        {
          path: "fixture/000000-upload.jpg",
          signedUrl: null,
          error: "Too many connections issued to the database",
        },
      ],
      error: null,
    });
    const res: any = {
      statusCode: 200,
      setHeader() {},
      getHeader() {},
      end() {},
      status(n: number) {
        this.statusCode = n;
        return this;
      },
      json(body: unknown) {
        this.body = body;
        return this;
      },
    };
    await handler(
      { method: "GET", headers: {}, query: { sessionId: "fixture" } } as any,
      res,
    );
    expect(res.statusCode).toBe(500);
    expect(alerts.report.mock.calls.at(-1)?.[0].error.message).toContain(
      "Too many connections issued to the database",
    );
  });
  it("lists a large computer upload without one concurrent storage request per photo", async () => {
    const sessionId = "550e8400-e29b-41d4-a716-446655440099";
    const photos = Array.from({ length: 307 }, (_, order) => ({
      name: `${String(order).padStart(6, "0")}-upload.jpg`,
      metadata: { size: 100 + order, mimetype: "image/jpeg" },
    })).reverse();
    let active = 0;
    let peak = 0;
    const sign = async (paths: string[]) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return paths.map((path) => ({
        path,
        signedUrl: `https://storage.invalid/${path}`,
        error: null,
      }));
    };
    storage.list.mockImplementation(async (_sessionId, { offset, limit }) => ({
      data: photos.slice(offset, offset + limit),
      error: null,
    }));
    storage.createSignedUrl.mockImplementation(async (path: string) => ({
      data: (await sign([path]))[0],
      error: null,
    }));
    storage.createSignedUrls.mockImplementation(async (paths: string[]) => ({
      data: (await sign(paths)).reverse(),
      error: null,
    }));
    const res: any = {
      statusCode: 200,
      setHeader() {},
      getHeader() {},
      end() {},
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(body: unknown) {
        this.body = body;
        return this;
      },
    };
    await handler(
      { method: "GET", headers: {}, query: { sessionId } } as any,
      res,
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.count).toBe(307);
    expect(res.body.files).toEqual(
      [...photos].reverse().map((photo, order) => ({
        name: photo.name,
        path: `${sessionId}/${photo.name}`,
        order,
        size: 100 + order,
        type: "image/jpeg",
        url: `https://storage.invalid/${sessionId}/${photo.name}`,
      })),
    );
    // Storage is isolated. This measures the application's actual fanout,
    // without inventing a provider capacity limit or a historical root cause.
    expect(peak).toBe(1);
    expect(storage.createSignedUrls).toHaveBeenCalledWith(
      photos.map((photo) => `${sessionId}/${photo.name}`),
      3600,
    );
  });
});

describe("v2 QR poll with signed URLs for the next ready wave", () => {
  const sessionId = "550e8400-e29b-41d4-a716-446655440099";
  it.each([
    { orders: [2, 0, 1], cursor: "1", signed: [1, 2] },
    { orders: [2, 0], cursor: "1", signed: [] },
    { orders: [3, 0, 1], cursor: "1", signed: [] },
    { orders: [2, 0, 1], cursor: "3", signed: [] },
    { orders: [2, 0, 1], cursor: "0", signed: [0, 1, 2] },
    { orders: [0, 2, 2], cursor: "1", signed: [] },
  ])(
    "returns full metadata for $orders from $cursor, signing $signed",
    async ({ orders, cursor, signed }) => {
      vi.clearAllMocks();
      const now = new Date();
      storage.download.mockResolvedValue({
        data: new Blob([
          JSON.stringify({
            v: 2,
            ownerId: "owner",
            mode: "batch",
            source: "phone",
            status: "uploading",
            expectedCount: 2,
            createdAt: now,
            lastActivityAt: now,
            expiresAt: new Date(+now + 3600000),
          }),
        ]),
        error: null,
      });
      const name = (order: number) =>
        String(order).padStart(6, "0") + "-upload.jpg";
      storage.list.mockResolvedValue({
        data: [
          { name: "_expected-count-3.json" },
          ...orders.map((order) => ({ name: name(order) })),
        ],
        error: null,
      });
      storage.createSignedUrls.mockImplementation(async (paths: string[]) => ({
        data: paths.map((path) => ({
          path,
          signedUrl: "https://fixture.invalid/" + path,
        })),
        error: null,
      }));
      const res: any = {
        setHeader() {},
        getHeader() {},
        end() {},
        status(code: number) {
          this.code = code;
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
          headers: {},
          query: { v: "2", sessionId, readyUrlsFromOrder: cursor },
        } as any,
        res,
      );
      expect(res.code).toBe(200);
      expect(res.body.count).toBe(orders.length);
      expect(res.body.expectedCount).toBe(3);
      expect(res.body.files.map((file: any) => file.order)).toEqual(
        [...orders].sort((a, b) => a - b),
      );
      expect(
        res.body.files
          .filter((file: any) => file.url)
          .map((file: any) => file.order),
      ).toEqual(signed);
      if (signed.length) {
        expect(storage.createSignedUrls).toHaveBeenCalledTimes(1);
        expect(storage.createSignedUrls.mock.calls[0][0]).toEqual(
          signed.map((i) => sessionId + "/" + name(i)),
        );
      } else {
        expect(storage.createSignedUrls).not.toHaveBeenCalled();
      }
    },
  );
});
