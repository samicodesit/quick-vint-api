export const DRAFT_GENERATION_PREPARING = "Preparing your photos…";
export const DRAFT_GENERATION_WAITING = "Still working on your draft…";

export type DraftGenerationPhase = "preparing" | "generating" | "settled";

// Only report the slowest leg of a slow request on the existing outcome
// event. No timers, URLs, photo data or additional network requests.
export function measureDraftStages() {
  let last = Date.now();
  let longest = 0;
  let stage = "";
  let current = "photos";
  let hidden = document.hidden;
  const visibility = () => {
    hidden ||= document.hidden;
  };
  document.addEventListener("visibilitychange", visibility);
  const mark = (next: string) => {
    const now = Date.now();
    if (now - last > longest) {
      longest = now - last;
      stage = current;
    }
    last = now;
    current = next;
  };
  return {
    mark,
    finish() {
      document.removeEventListener("visibilitychange", visibility);
      mark("done");
      return longest >= 5000
        ? {
            stage,
            durationMs: longest,
            phase: hidden ? "backgrounded" : "foreground",
          }
        : {};
    },
  };
}

// The generation API averaged 6.6 seconds across 72 successful web drafts.
const followUpMessages = [
  [2000, "Thinking what the buyers want to read…"],
  [4000, "Writing item description…"],
  [9000, DRAFT_GENERATION_WAITING],
] as const;

export function createDraftGenerationProgress(
  publish: (message: string) => void,
) {
  let timers: ReturnType<typeof setTimeout>[] = [];
  function stopTimers() {
    timers.forEach((timer) => clearTimeout(timer));
    timers = [];
  }
  return {
    setPhase(phase: DraftGenerationPhase) {
      stopTimers();
      if (phase === "preparing") publish(DRAFT_GENERATION_PREPARING);
      if (phase === "generating") {
        publish("Inspecting your item carefully…");
        timers = followUpMessages.map(([ms, message]) =>
          setTimeout(() => publish(message), ms),
        );
      }
    },
    clear() {
      stopTimers();
      publish("");
    },
  };
}
