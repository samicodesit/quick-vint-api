import type { CreditPackId } from "../../utils/tierConfig";

type Interval = "monthly" | "annual" | "once";
export function mountSellerPlans(
  host: HTMLElement,
  language: string,
  initial: Interval | "packs",
  checkout: (
    id: "starter" | "pro" | CreditPackId,
    mode: Interval,
    button: HTMLButtonElement,
  ) => Promise<void>,
  reposition?: () => void,
): void;
