import { expect, it, vi } from "vitest";
import {
  DraftAutosave,
  DraftQueue,
  draftQueueStorage,
  draftBatchPlan,
  draftGenerationAllowance,
} from "../draftWorkflow";
import type { MobileUsage } from "../generationClient";
import type { Draft } from "../draftContracts";
const draft = {
  id: "draft",
  title: "",
  description: "",
  version: 1,
  settings: {},
  input_version: 1,
} as Draft;
it("serializes autosaves and retains edits made while a save is in flight", async () => {
  let finish!: (v: Draft) => void;
  const sent: any[] = [];
  const autosave = new DraftAutosave(
    draft,
    async (value) => {
      sent.push(value);
      if (sent.length === 1)
        return new Promise<Draft>((r) => {
          finish = r;
        });
      return { ...draft, ...value, version: 3 };
    },
    () => {},
  );
  autosave.edit({ title: "First" });
  const flushing = autosave.flush();
  autosave.edit({ description: "During save" });
  finish({ ...draft, title: "First", version: 2 });
  await flushing;
  expect(sent).toHaveLength(2);
  expect(sent[1]).toMatchObject({
    expectedVersion: 2,
    title: "First",
    description: "During save",
  });
  expect(autosave.dirty).toBe(false);
});
it("keeps failed edits dirty for recovery and blocks accidental overwrite", async () => {
  const autosave = new DraftAutosave(
    draft,
    async () => {
      throw Object.assign(new Error("Conflict"), { code: "draft_conflict" });
    },
    () => {},
  );
  autosave.edit({ title: "Keep me" });
  await expect(autosave.flush()).rejects.toThrow("Conflict");
  expect(autosave.dirty).toBe(true);
  expect(autosave.value.title).toBe("Keep me");
});
it("retains the confirmed state until a Listed save succeeds", async () => {
  let fail = true;
  const autosave = new DraftAutosave(
    { ...draft, state: "draft" },
    async (input) => {
      if (fail) throw new Error("Unavailable");
      return { ...draft, ...input, version: 2 };
    },
    () => {},
  );
  autosave.edit({ state: "done" });
  await expect(autosave.flush()).rejects.toThrow("Unavailable");
  expect(autosave.savedState).toBe("draft");
  expect(autosave.value.state).toBe("done");
  fail = false;
  await autosave.flush();
  expect(autosave.savedState).toBe("done");
});
it("restores the original saved version so another device's newer edits require a conflict choice", async () => {
  let attemptedVersion = 0;
  const autosave = new DraftAutosave(
    { ...draft, version: 2 },
    async (input) => {
      attemptedVersion = input.expectedVersion;
      if (input.expectedVersion !== 2) throw new Error("Conflict");
      return { ...draft, ...input, version: 3 };
    },
    () => {},
  );
  autosave.restore({ ...draft, title: "Old tab edits" }, 1);
  await expect(autosave.flush()).rejects.toThrow("Conflict");
  expect(attemptedVersion).toBe(1);
  expect(autosave.savedVersion).toBe(1);
  expect(autosave.value.title).toBe("Old tab edits");
  expect(autosave.dirty).toBe(true);
});
it("pauses after the active item and isolates item failures", async () => {
  const attempted: string[] = [];
  const queue = new DraftQueue(
    async (id) => {
      attempted.push(id);
      if (id === "a") queue.pause();
    },
    () => {},
  );
  await queue.start(["a", "b"]);
  expect(attempted).toEqual(["a"]);
  expect(queue.remaining).toEqual(["b"]);
  await queue.resume();
  expect(attempted).toEqual(["a", "b"]);
  const failed = new DraftQueue(
    async (id) => {
      if (id === "bad") throw new Error("Upload unavailable");
    },
    () => {},
  );
  await failed.start(["bad", "good"]);
  expect(failed.failed.get("bad")).toBe("Upload unavailable");
  expect(failed.completed).toEqual(["good"]);
});
it("keeps batch positions when the first item is removed or fails and resets for single items", async () => {
  const calls: unknown[] = [];
  const queue = new DraftQueue(
    async (id) => {
      calls.push(queue.batchPosition(id));
      if (id === "a") {
        queue.pause();
        throw new Error("Missing image");
      }
    },
    () => {},
  );
  await queue.start(["a", "b"]);
  queue.failed.delete("a");
  await queue.resume();
  await queue.start(["single"]);
  expect(calls).toEqual(["first", "later", undefined]);
});

it("estimates mixed batch costs in order without skipping an unaffordable Back", () => {
  const ids = ["front", "pair", "attached"];
  const backs = new Set(["pair"]);
  expect(draftBatchPlan(ids, backs, 2)).toEqual({ count: 1, total: 4 });
  expect(draftBatchPlan(ids, backs, 3)).toEqual({ count: 2, total: 4 });
  expect(draftBatchPlan(ids, backs, 4)).toEqual({ count: 3, total: 4 });
  expect(draftBatchPlan(ids, new Set(), 1)).toEqual({ count: 1, total: 3 });
});
it("keeps a paused pair's place and original Back choice through a paid resume", async () => {
  let credits = 3;
  const calls: string[] = [];
  const queue: DraftQueue = new DraftQueue(
    async (id) => {
      credits -= 2;
      calls.push(id);
    },
    () => {},
    async () => {
      queue.waitingForCredits = credits < 2;
      return !queue.waitingForCredits;
    },
  );
  const backs = new Set(["a", "b"]);
  await queue.start(["a", "b"], backs);
  backs.clear();
  expect(queue.remaining).toEqual(["b"]);
  expect(queue.backIds.has("b")).toBe(true);
  expect(queue.waitingForCredits).toBe(true);
  expect(queue.batchPosition("b")).toBe("later");
  credits += 10;
  await queue.resume();
  await queue.resume();
  expect(calls).toEqual(["a", "b"]);
  expect(queue.waitingForCredits).toBe(false);
  await queue.start(["new"]);
  expect(queue.backIds.size).toBe(0);
});
it("requeues a confirmed quota rejection but never marks it completed", async () => {
  let denied = true;
  const queue: DraftQueue = new DraftQueue(
    async () => {
      if (denied) {
        queue.waitingForCredits = true;
        throw Object.assign(new Error("Quota"), { status: 429 });
      }
    },
    () => {},
  );
  await queue.start(["a", "b"]);
  expect(queue.remaining).toEqual(["a", "b"]);
  expect(queue.completed).toEqual([]);
  expect(queue.failed.size).toBe(0);
  denied = false;
  await queue.resume();
  expect(queue.completed).toEqual(["a", "b"]);
});
it("honors pause during a pending refund check before consuming an item", async () => {
  const queue: DraftQueue = new DraftQueue(
    async () => {
      throw new Error("unexpected generation");
    },
    () => {},
    async () => {
      queue.pause();
      return true;
    },
  );
  await queue.start(["a", "b"]);
  expect(queue.remaining).toEqual(["a", "b"]);
  expect(queue.failed.size).toBe(0);
});
it("keeps a short-lived batch across tab loss and never restores checkout from it", () => {
  const storage = () => {
    const data = new Map<string, string>();
    return {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
    };
  };
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("sessionStorage", storage());
  try {
    const value = {
      expires: Date.now() + 60000,
      remaining: ["two", "three"],
      backIds: ["three"],
      waitingForCredits: false,
    };
    draftQueueStorage("one").write(JSON.stringify(value), true);
    vi.stubGlobal("sessionStorage", storage());
    const recovered = draftQueueStorage("one");
    expect(draftQueueStorage("other").read()).toBeUndefined();
    expect(recovered.read()).toEqual(value);
    recovered.write(
      JSON.stringify({ ...value, waitingForCredits: true }),
      false,
    );
    vi.stubGlobal("sessionStorage", storage());
    expect(draftQueueStorage("one").read()).toBeUndefined();
    recovered.write(
      JSON.stringify({ ...value, expires: Date.now() - 1 }),
      true,
    );
    vi.stubGlobal("sessionStorage", storage());
    expect(draftQueueStorage("one").read()).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});
it("keeps the active checkpoint through both pending-result pause notifications", async () => {
  const preserved: boolean[] = [];
  const queue: DraftQueue = new DraftQueue(
    async (id) => {
      if (id === "two")
        throw Object.assign(new Error("pending"), {
          code: "generation_commit_pending",
        });
    },
    () => {
      if (queue.failed.has("two")) preserved.push(queue.keepBatchBackup);
    },
  );
  await queue.start(["one", "two", "three", "four", "five", "six"]);
  expect(preserved).toEqual([true, true]);
  expect(queue.remaining).toHaveLength(4);
  queue.waitingForCredits = true;
  expect(queue.keepBatchBackup).toBe(false);
});
it("restores 2 of 6 paused and only runs the four untouched items on Resume", async () => {
  const ids = Array.from({ length: 6 }, () => crypto.randomUUID());
  const generated: string[] = [];
  const queue = new DraftQueue(
    async (id) => {
      generated.push(id);
    },
    () => {},
  );
  queue.remaining = ids.slice(1);
  queue.completed = [ids[0]];
  queue.paused = true;
  queue.acceptSavedResult(ids[1]);
  queue.acceptSavedResult(ids[1]);
  expect(queue.paused).toBe(true);
  expect(queue.completed).toEqual(ids.slice(0, 2));
  expect(generated).toEqual([]);
  await queue.resume();
  expect(generated).toEqual(ids.slice(2));
  expect(queue.completed).toEqual(ids);
});
it("clears a confirmed result from failed without removing the next draft", () => {
  const queue = new DraftQueue(
    async () => {},
    () => {},
  );
  queue.remaining = ["third"];
  queue.failed.set("second", "pending");
  queue.acceptSavedResult("second");
  expect(queue.remaining).toEqual(["third"]);
  expect(queue.completed).toEqual(["second"]);
  expect(queue.failed.size).toBe(0);
});
it("stops the queue on quota exhaustion or an uncertain result", async () => {
  for (const failure of [
    { status: 429 },
    { code: "generation_commit_pending" },
    { code: "network_error" },
  ]) {
    const queue = new DraftQueue(
      async () => {
        throw Object.assign(new Error("Check before retrying"), failure);
      },
      () => {},
    );
    await queue.start(["first", "second"]);
    expect(queue.remaining).toEqual(["second"]);
    expect(queue.paused).toBe(true);
  }
});
it("checks the server allowance and minute reset before resuming a batch", async () => {
  const usage = {
    canGenerate: true,
    remaining: { generations: 2, minute: 0 },
    resetsAt: { minute: new Date(Date.now() + 30000).toISOString() },
  } as MobileUsage;
  expect(() => draftGenerationAllowance(usage)).toThrow(/Try again in/);
  expect(
    draftGenerationAllowance({
      ...usage,
      remaining: { ...usage.remaining, minute: 1 },
    }),
  ).toBe(2);
  expect(() => draftGenerationAllowance(null)).toThrow(/could not be checked/);
  const attempted: string[] = [];
  const queue = new DraftQueue(
    async (id) => {
      attempted.push(id);
    },
    () => {},
  );
  queue.remaining = ["a", "b", "c"];
  await queue.resume(2);
  expect(attempted).toEqual(["a", "b"]);
  expect(queue.remaining).toEqual(["c"]);
  expect(queue.paused).toBe(true);
});
