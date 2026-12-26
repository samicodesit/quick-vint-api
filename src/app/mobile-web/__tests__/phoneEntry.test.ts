import { afterEach, beforeEach, expect, it, vi, type Mock } from "vitest";
import { setImmediate } from "node:timers/promises";

const request = vi.hoisted(() => vi.fn());
vi.mock("../api", () => ({ fetchMobileJson: request }));
vi.mock("../ui", () => ({ uiText: (text: string) => text }));

let entry: ReturnType<(typeof import("../phoneEntry.js"))["mountPhoneEntry"]>;
let snapshot: Record<string, unknown>;
let confirmation: Record<string, unknown>;
let receive: Mock<(files: File[], batch: boolean) => Promise<void>>;
const settle = async () => {
  for (let i = 0; i < 10; i++) await setImmediate();
};

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  request.mockReset();
  const node = () => ({
    textContent: "",
    hidden: true,
    setAttribute: vi.fn(),
    replaceChildren: vi.fn(),
    querySelector: vi.fn(() => node()),
  });
  vi.stubGlobal("window", {
    matchMedia: () => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
    location: { origin: "https://local.test" },
    qrcode: () => ({
      addData: vi.fn(),
      make: vi.fn(),
      createDataURL: () => "data:image/gif;base64,fixture",
    }),
  });
  vi.stubGlobal("document", {
    createElement: node,
    head: { append: (script: { onload: () => void }) => script.onload() },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(new Blob(["retained original"]))),
  );
  snapshot = {
    status: "uploading",
    complete: false,
    expectedCount: 1,
    count: 1,
    files: [{ name: "000000-upload.jpg", order: 0, url: "/photo" }],
  };
  confirmation = { complete: true };
  request.mockImplementation(async (url: string) => {
    if (url.includes("action=complete")) return confirmation;
    if (url.includes("action=")) return {};
    return snapshot;
  });
  receive = vi.fn(async (_files: File[], _batch: boolean) =>
    entry.update(null),
  );
  const root = {
    querySelector: () => node(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as HTMLElement;
  entry = (await import("../phoneEntry.js")).mountPhoneEntry(root, receive);
});

afterEach(() => {
  entry.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("imports a full v2 wave while the phone still reports uploading", async () => {
  entry.update("single");
  await settle();
  expect(receive).toHaveBeenCalledTimes(1);
  expect(receive.mock.calls[0][0][0]).toBeInstanceOf(File);
  const complete = request.mock.calls.find(([url]) =>
    url.includes("action=complete"),
  );
  expect(complete?.[1]).toMatchObject({
    method: "POST",
    body: JSON.stringify({ expectedCount: 1, orders: [0] }),
  });
  expect(
    request.mock.calls.some(([url]) => url.includes("action=cleanup")),
  ).toBe(true);
});

it.each([
  { expectedCount: 2, count: 1 },
  { expectedCount: 1, count: 2 },
  { expectedCount: null, count: 1 },
  { files: [{ name: "wrong-order.jpg", order: 1, url: "/photo" }] },
])(
  "keeps incomplete or inconsistent snapshots available: %j",
  async (change) => {
    Object.assign(snapshot, change);
    entry.update("batch");
    await settle();
    expect(receive).not.toHaveBeenCalled();
    expect(
      request.mock.calls.some(([url]) => url.includes("action=complete")),
    ).toBe(false);
    expect(
      request.mock.calls.some(([url]) => url.includes("action=cleanup")),
    ).toBe(false);
  },
);

it("keeps the session when confirmation says photos are still settling", async () => {
  confirmation = { complete: false };
  entry.update("batch");
  await settle();
  expect(receive).not.toHaveBeenCalled();
  expect(
    request.mock.calls.some(([url]) => url.includes("action=cleanup")),
  ).toBe(false);
});

it("keeps the stored wave when confirmation rejects a changed photo count", async () => {
  request.mockImplementation(async (url: string) => {
    if (url.includes("action=complete")) throw new Error("changed count");
    return url.includes("action=") ? {} : snapshot;
  });
  entry.update("batch");
  await settle();
  expect(receive).not.toHaveBeenCalled();
  expect(
    request.mock.calls.some(([url]) => url.includes("action=cleanup")),
  ).toBe(false);
});

it("does not retire photos when the local import fails", async () => {
  receive.mockRejectedValueOnce(new Error("local storage unavailable"));
  entry.update("single");
  await settle();
  expect(receive).toHaveBeenCalledTimes(1);
  expect(
    request.mock.calls.some(([url]) => url.includes("action=cleanup")),
  ).toBe(false);
});

it("waits for the local import before retiring its stored source", async () => {
  let release!: () => void;
  receive.mockImplementationOnce(
    () => new Promise<void>((resolve) => (release = resolve)),
  );
  entry.update("single");
  await settle();
  expect(receive).toHaveBeenCalledTimes(1);
  expect(
    request.mock.calls.some(([url]) => url.includes("action=cleanup")),
  ).toBe(false);
  entry.update(null);
  release();
  await settle();
  expect(
    request.mock.calls.some(([url]) => url.includes("action=cleanup")),
  ).toBe(true);
});

it("ignores a downloaded wave after its workspace is disposed", async () => {
  let release!: (response: Response) => void;
  vi.mocked(fetch).mockImplementationOnce(
    () => new Promise((resolve) => (release = resolve)),
  );
  entry.update("single");
  await settle();
  entry.dispose();
  release(new Response(new Blob(["retained original"])));
  await settle();
  expect(receive).not.toHaveBeenCalled();
  expect(
    request.mock.calls.some(([url]) => url.includes("action=complete")),
  ).toBe(false);
});
