import { afterEach, expect, it, vi } from "vitest";
import { consumeBatchReturn, rememberBatchReturn } from "../batchEntry";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("resumes a batch once after OAuth or a matching email link", () => {
  vi.stubGlobal("window", { location: { hash: "#batch" } });
  vi.stubGlobal("sessionStorage", memoryStorage());
  vi.stubGlobal("localStorage", memoryStorage());
  rememberBatchReturn();
  expect(consumeBatchReturn()).toBe("/app?ref=home_batch#batch");
  expect(consumeBatchReturn()).toBe("/app");
  rememberBatchReturn("Seller@example.invalid");
  expect(consumeBatchReturn("other@example.invalid")).toBe("/app");
  expect(consumeBatchReturn("seller@example.invalid")).toBe(
    "/app?ref=home_batch#batch",
  );
});

it("opens the normal workspace after a newer ordinary sign-in or expiry", () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", { location: { hash: "#batch" } });
  vi.stubGlobal("sessionStorage", memoryStorage());
  rememberBatchReturn();
  window.location.hash = "";
  rememberBatchReturn();
  expect(consumeBatchReturn()).toBe("/app");
  window.location.hash = "#batch";
  rememberBatchReturn();
  vi.advanceTimersByTime(60 * 60 * 1000);
  expect(consumeBatchReturn()).toBe("/app");
});
