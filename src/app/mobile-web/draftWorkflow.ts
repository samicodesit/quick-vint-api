import { uiFormat, uiText } from "./ui";
import type { Draft } from "./draftContracts";
import type { BatchPosition, MobileUsage } from "./generationClient";

export function draftGenerationAllowance(usage: MobileUsage | null): number {
  if (!usage)
    throw new Error(
      uiText("Your usage could not be checked. Try again before generating."),
    );
  const reset = Date.parse(
    typeof usage.resetsAt?.minute === "string" ? usage.resetsAt.minute : "",
  );
  if (usage.remaining?.minute === 0 && reset > Date.now())
    throw new Error(
      uiFormat(
        "Please wait before generating more items. Try again in {0} seconds. Your drafts are saved.",
        [Math.ceil((reset - Date.now()) / 1000)],
      ),
    );
  if (usage.canGenerate === false)
    throw new Error(
      uiText(
        "You have reached your current generation limit. Your drafts are still saved.",
      ),
    );
  const available = usage.remaining?.generations;
  if (
    typeof available !== "number" ||
    !Number.isSafeInteger(available) ||
    available < 0
  )
    throw new Error(
      uiText("Your generation allowance could not be checked. Try again."),
    );
  if (!available)
    throw new Error(
      uiText(
        "You have no generations left in your current allowance. Your drafts are still saved.",
      ),
    );
  return available;
}

type Edits = Pick<
  Draft,
  "title" | "description" | "textVariants" | "settings" | "state"
>;
export class DraftAutosave {
  value: Draft;
  dirty = false;
  private revision = 0;
  private saved: Draft;
  private pending?: Promise<void>;
  constructor(
    draft: Draft,
    private save: (
      input: Edits & { draftId: string; expectedVersion: number },
    ) => Promise<Draft>,
    private status: (value: "saving" | "saved" | "error") => void,
  ) {
    this.value = draft;
    this.saved = draft;
  }
  edit(edits: Partial<Edits>) {
    this.value = { ...this.value, ...edits };
    this.dirty = true;
    this.revision++;
  }
  get savedVersion() {
    return this.saved.version;
  }
  get savedState() {
    return this.saved.state;
  }
  restore(edits: Edits, baseVersion: number) {
    this.saved = { ...this.saved, version: baseVersion };
    this.edit(edits);
  }
  flush(): Promise<void> {
    if (this.pending) return this.pending;
    this.pending = this.persist().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }
  private async persist() {
    try {
      while (this.dirty) {
        this.status("saving");
        const revision = this.revision;
        const value = this.value;
        const saved = await this.save({
          draftId: value.id,
          expectedVersion: this.saved.version,
          title: value.title,
          description: value.description,
          textVariants: value.textVariants,
          settings: value.settings,
          state: value.state,
        });
        this.saved = saved;
        this.value =
          revision === this.revision
            ? saved
            : {
                ...saved,
                title: this.value.title,
                description: this.value.description,
                textVariants: this.value.textVariants,
                settings: this.value.settings,
                state: this.value.state,
              };
        this.dirty = revision !== this.revision;
      }
      this.status("saved");
    } catch (error) {
      this.status("error");
      throw error;
    }
  }
}

// A batch runs in the chosen order. A cheaper item later in the queue
// cannot jump ahead of a requested pair that still needs two credits.
export function draftBatchPlan(
  ids: string[],
  backIds: ReadonlySet<string>,
  credits: number,
) {
  let count = 0;
  let total = 0;
  for (const id of ids) {
    total += backIds.has(id) ? 2 : 1;
    if (total <= credits) count++;
  }
  return { count, total };
}

// A tab may disappear between saving the result and starting the next item.
// Keep only the running batch's IDs, versions and choices outside that tab.
// The fallback can offer Resume, never authorize spending on a payment return.
export function draftQueueStorage(key: string) {
  let owned: string | null = null;
  const clearBackup = () => {
    if (owned && localStorage.getItem(key) === owned)
      localStorage.removeItem(key);
    owned = null;
  };
  return {
    read() {
      try {
        const session = sessionStorage.getItem(key);
        if (session) {
          owned = session;
          return JSON.parse(session);
        }
      } catch {}
      try {
        owned = localStorage.getItem(key);
        const backup = JSON.parse(owned || "null");
        if (
          backup &&
          backup.expires > Date.now() &&
          backup.waitingForCredits === false
        )
          return backup;
        clearBackup();
      } catch {}
    },
    write(snapshot: string | null, running: boolean, preserve = false) {
      try {
        if (snapshot) sessionStorage.setItem(key, snapshot);
        else sessionStorage.removeItem(key);
      } catch {}
      try {
        if (snapshot && running) {
          owned = snapshot;
          localStorage.setItem(key, snapshot);
        } else if (!preserve) clearBackup();
      } catch {}
    },
    clear() {
      try {
        localStorage.removeItem(key);
      } catch {}
      try {
        sessionStorage.removeItem(key);
      } catch {}
    },
  };
}

export class DraftQueue {
  backIds = new Set<string>();
  waitingForCredits = false;
  // Unset for a single item, null for a restored batch with unknown ordering.
  firstBatchItemId?: string | null;
  batchPosition(id: string): BatchPosition | undefined {
    if (this.firstBatchItemId === undefined) return undefined;
    return id === this.firstBatchItemId ? "first" : "later";
  }
  active: string | null = null;
  remaining: string[] = [];
  completed: string[] = [];
  failed = new Map<string, string>();
  running = false;
  paused = false;
  get keepBatchBackup() {
    // A pending operation pauses before the running flag is cleared. Keep
    // its pre-failure snapshot through both notifications, without errors.
    return (
      this.firstBatchItemId !== undefined &&
      !this.waitingForCredits &&
      this.remaining.length > 0 &&
      (this.paused || !this.running)
    );
  }
  acceptSavedResult(id: string) {
    if (this.running || (this.remaining[0] !== id && !this.failed.has(id)))
      return;
    if (this.remaining[0] === id) this.remaining.shift();
    this.failed.delete(id);
    if (!this.completed.includes(id)) this.completed.push(id);
    this.changed();
  }
  constructor(
    private generate: (id: string, nextAllowedId?: string) => Promise<void>,
    private changed: () => void,
    private canStart?: (id: string) => Promise<boolean>,
  ) {}
  async start(ids: string[], batchBackIds?: Set<string>) {
    if (this.running) throw new Error(uiText("A batch is already running."));
    if (!ids.length || ids.length > 20 || new Set(ids).size !== ids.length)
      throw new Error(uiText("Choose between 1 and 20 items."));
    this.firstBatchItemId = ids.length > 1 || batchBackIds ? ids[0] : undefined;
    this.backIds = new Set(batchBackIds);
    this.remaining = [...ids];
    this.completed = [];
    this.failed.clear();
    await this.resume();
  }
  pause() {
    this.paused = true;
    this.changed();
  }
  async resume(limit = 20) {
    if (this.running) return;
    this.waitingForCredits = false;
    this.paused = false;
    this.running = true;
    this.changed();
    try {
      let attempted = 0;
      while (this.remaining.length && !this.paused && attempted < limit) {
        if (this.firstBatchItemId !== undefined && this.canStart) {
          const next = this.remaining[0];
          if (!(await this.canStart(next)) || this.paused) break;
          if (this.remaining[0] !== next) continue;
        }
        this.active = this.remaining.shift()!;
        this.changed();
        try {
          const nextAllowedId =
            attempted + 1 < limit ? this.remaining[0] : undefined;
          await this.generate(this.active, nextAllowedId);
          this.completed.push(this.active);
        } catch (error) {
          if (this.waitingForCredits) {
            this.remaining.unshift(this.active);
            this.paused = true;
            break;
          }
          this.failed.set(
            this.active,
            error instanceof Error
              ? error.message
              : uiText("This item could not be generated."),
          );
          const details = error as { status?: number; code?: string };
          if (
            details.status === 401 ||
            details.status === 429 ||
            [
              "generation_in_progress",
              "generation_commit_pending",
              "network_error",
            ].includes(details.code || "")
          )
            this.paused = true;
        }
        this.active = null;
        attempted++;
        this.changed();
      }
    } finally {
      if (this.remaining.length) this.paused = true;
      this.active = null;
      this.running = false;
      this.changed();
    }
  }
}
