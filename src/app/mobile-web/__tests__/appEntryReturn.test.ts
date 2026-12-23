import { afterEach, expect, it, vi } from "vitest";
import {
  consumeAppEntryReturn,
  consumeGuestBuy,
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

it.each([
  ["1", "starter", "monthly"],
  ["1", "pro", "annual"],
  ["credits", "credits_30", "once"],
])(
  "consumes a matching pricing Pay click once for %s / %s / %s",
  (plans, id, mode) => {
    vi.stubGlobal("sessionStorage", memoryStorage());
    const fresh = () =>
      new URL(
        "https://autolister.app/app?plans=" +
          plans +
          "&selection=" +
          id +
          "&interval=" +
          mode +
          "&buy=1",
      );
    const key = "autolister:guest-buy:v1";
    expect(consumeGuestBuy(fresh())).toBeNull();
    const pending = () =>
      sessionStorage.setItem(key, JSON.stringify({ id, mode, at: Date.now() }));
    for (const extra of [
      "&checkout=cancel",
      "&guest_pack=x",
      "&selection=starter",
      "&buy=1",
      "&signin=1",
    ]) {
      pending();
      expect(consumeGuestBuy(new URL(fresh() + extra))).toBeNull();
      expect(consumeGuestBuy(fresh())).toBeNull();
    }
    sessionStorage.setItem(
      key,
      JSON.stringify({ id, mode, at: Date.now() - 120001 }),
    );
    expect(consumeGuestBuy(fresh())).toBeNull();
    pending();
    const url = fresh();
    expect(consumeGuestBuy(url)).toEqual({ id, mode });
    expect(url.searchParams.has("buy")).toBe(false);
    expect(consumeGuestBuy(fresh())).toBeNull();
  },
);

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
