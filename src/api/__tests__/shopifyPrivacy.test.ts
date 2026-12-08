import { createHmac } from "node:crypto";
import { Readable } from "node:stream";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { afterEach, expect, it, vi } from "vitest";
import privacy from "../../../api/shopify/privacy";

afterEach(() => vi.unstubAllEnvs());

async function delivery(topic: string, signature: string) {
  const request = Object.assign(Readable.from([Buffer.from("{}")]), {
    method: "POST",
    headers: { "x-shopify-topic": topic, "x-shopify-hmac-sha256": signature },
  });
  const reply = {
    code: 0,
    setHeader: vi.fn(),
    end: vi.fn(),
    status(code: number) {
      this.code = code;
      return this;
    },
  };
  await privacy(
    request as unknown as VercelRequest,
    reply as unknown as VercelResponse,
  );
  return reply.code;
}

it("acknowledges Shopify privacy topics only with a valid body signature", async () => {
  vi.stubEnv("SHOPIFY_APP_CLIENT_SECRET", "fixture-secret");
  const sign = (raw: string) =>
    createHmac("sha256", "fixture-secret").update(raw).digest("base64");
  for (const topic of [
    "customers/data_request",
    "customers/redact",
    "shop/redact",
  ])
    expect(await delivery(topic, sign("{}"))).toBe(200);
  expect(await delivery("shop/redact", sign("{ }"))).toBe(401);
  expect(await delivery("orders/create", sign("{}"))).toBe(400);
});
