import type { MobileUsage } from "./generationClient";
import { uiFormat, uiLanguageTag, uiText } from "./ui";

export function mountDraftUsageMeter(
  root: HTMLElement,
  userId: string,
  getMore?: () => void,
) {
  const meter = root.querySelector<HTMLElement>("[data-draft-free-meter]");
  const free = meter?.querySelector<HTMLElement>("[data-draft-free-status]");
  const label = free?.querySelector<HTMLElement>("[data-draft-free-label]");
  const ticks = free?.querySelectorAll(".draft-free-ticks i");
  const credits = meter?.querySelector<HTMLElement>(
    "[data-draft-usage-credits]",
  );
  const creditsValue = credits?.querySelector<HTMLElement>(
    "[data-draft-credits-value]",
  );
  const number = new Intl.NumberFormat(uiLanguageTag());
  const count = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value)
      ? Math.max(0, value)
      : null;

  const completedKey = `autolister.web.completed-draft.${userId}`;
  let hasCompletedDraft = false;
  try {
    hasCompletedDraft = localStorage.getItem(completedKey) === "1";
  } catch {}
  function rememberCompletedDraft() {
    if (hasCompletedDraft) return;
    hasCompletedDraft = true;
    try {
      localStorage.setItem(completedKey, "1");
    } catch {}
  }

  function renderMeter(usage: MobileUsage) {
    if (!meter || !free || !label || !ticks || !credits || !creditsValue)
      return;
    if (!hasCompletedDraft) {
      meter.hidden = true;
      return;
    }
    const plan = usage.plan;
    const subscribed =
      (plan?.isPaid === true || Boolean(plan?.tier && plan.tier !== "free")) &&
      (!plan?.status || ["active", "trialing"].includes(plan.status));
    const creditCount = count(usage.remaining?.packCredits);
    const freeLimit = count(usage.limits?.freeLifetime);
    const freeRemaining = count(usage.remaining?.freeLifetime);
    const showFree =
      !subscribed &&
      !creditCount &&
      freeLimit !== null &&
      freeRemaining !== null;

    free.hidden = !showFree;
    if (showFree) {
      const remaining = Math.min(freeLimit, freeRemaining);
      const text = remaining
        ? uiFormat("{0} of {1} free drafts left", [
            number.format(remaining),
            number.format(freeLimit),
          ])
        : uiText("No free drafts left");
      if (label.textContent !== text) label.textContent = text;
      const showTicks = freeLimit === ticks.length;
      const tickGroup = free.querySelector<HTMLElement>(".draft-free-ticks");
      if (tickGroup) tickGroup.hidden = !showTicks;
      ticks.forEach((tick, index) =>
        tick.toggleAttribute("data-available", showTicks && index < remaining),
      );
    }

    for (const [period, alias] of [
      ["daily", "day"],
      ["monthly", "month"],
    ] as const) {
      const cell = meter.querySelector<HTMLElement>(
        `[data-draft-quota="${period}"]`,
      )!;
      cell.hidden =
        !subscribed || (period === "daily" && usage.limits?.daily === null);
      if (cell.hidden) continue;
      const limit = count(usage.limits?.[period]);
      const remaining = count(
        usage.remaining?.[period] ?? usage.remaining?.[alias],
      );
      const used =
        limit !== null && remaining !== null
          ? Math.max(0, limit - remaining)
          : null;
      const value = cell.querySelector<HTMLElement>(
        "[data-draft-quota-value]",
      )!;
      const track = cell.querySelector<HTMLElement>(".draft-usage-track")!;
      const text =
        usage.limits?.[period] === null
          ? uiText("Unlimited")
          : limit !== null && used !== null
            ? `${number.format(used)} / ${number.format(limit)}`
            : "–";
      if (value.textContent !== text) value.textContent = text;
      track.hidden = used === null || !limit;
      track.style.setProperty(
        "--draft-usage-percent",
        `${used !== null && limit ? (100 * used) / limit : 0}%`,
      );
    }

    credits.hidden = !(
      creditCount ||
      (!subscribed && !showFree && creditCount !== null)
    );
    const text = number.format(creditCount ?? 0);
    if (creditsValue.textContent !== text) creditsValue.textContent = text;
    meter.hidden = !subscribed && !showFree && credits.hidden;
  }
  const more = meter?.querySelector<HTMLButtonElement>("[data-draft-get-more]");
  if (getMore) more?.addEventListener("click", getMore);
  return {
    rememberCompletedDraft,
    updateUsage(usage: MobileUsage) {
      if (usage.hasCompletedDraft) rememberCompletedDraft();
      renderMeter(usage);
    },
    dispose() {
      if (getMore) more?.removeEventListener("click", getMore);
      if (meter) meter.hidden = true;
    },
  };
}
