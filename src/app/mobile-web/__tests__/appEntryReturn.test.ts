import { afterEach, expect, it, vi } from "vitest";
import {
  consumeAppEntryReturn,
  rememberAppEntryReturn,
} from "../appEntryReturn";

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
  rememberAppEntryReturn();
  expect(consumeAppEntryReturn()).toBe("/app?ref=home_batch#batch");
  expect(consumeAppEntryReturn()).toBe("/app");
  rememberAppEntryReturn("Seller@example.invalid");
  expect(consumeAppEntryReturn("other@example.invalid")).toBe("/app");
  expect(consumeAppEntryReturn("seller@example.invalid")).toBe(
    "/app?ref=home_batch#batch",
  );
});

it("opens the normal workspace after a newer ordinary sign-in or expiry", () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", { location: { hash: "#batch" } });
  vi.stubGlobal("sessionStorage", memoryStorage());
  rememberAppEntryReturn();
  window.location.hash = "";
  rememberAppEntryReturn();
  expect(consumeAppEntryReturn()).toBe("/app");
  window.location.hash = "#batch";
  rememberAppEntryReturn();
  vi.advanceTimersByTime(60 * 60 * 1000);
  expect(consumeAppEntryReturn()).toBe("/app");
});

it.each(["1", "credits"])(
  "keeps the pricing selection after sign-in for %s",
  (plans) => {
    vi.stubGlobal("window", {
      location: { search: "?plans=" + plans, hash: "" },
    });
    vi.stubGlobal("sessionStorage", memoryStorage());
    vi.stubGlobal("localStorage", memoryStorage());
    rememberAppEntryReturn();
    expect(consumeAppEntryReturn()).toBe("/app?plans=" + plans);
    expect(consumeAppEntryReturn()).toBe("/app");
    rememberAppEntryReturn("seller@example.invalid");
    expect(consumeAppEntryReturn("other@example.invalid")).toBe("/app");
    expect(consumeAppEntryReturn("seller@example.invalid")).toBe(
      "/app?plans=" + plans,
    );
  },
);
