import { uiFormat, uiText } from "./ui";

export type BatchOffer = {
  remaining: number;
  selection?: { id: string; mode: "monthly" | "annual" | "once" };
};

export function batchEntryCopy() {
  return {
    single: uiText("Single"),
    batch: uiText("Batch"),
    disclosure: uiText("First draft free. Extra items need credits."),
    oneEach: uiText("One per photo"),
    group: uiText("Group photos"),
    continueBatch: uiText("Continue batch"),
    finishGrouping: uiText("Group all photos first."),
    remaining: (count: number) => uiFormat("Items left: {0}", [count]),
    signIn: uiText("Sign in to continue"),
  };
}
