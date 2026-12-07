const DAY = 86_400_000;

export type FirstPaymentEvidence = {
  userId: string;
  kind: "subscription" | "pack";
  time: number;
};
type Draft = {
  userId: string;
  client: "mobile_web" | "extension";
  requestId: string;
  time: number;
};
type Cohort = { variant: "a" | "b"; time: number };

export function buildRedesignOutcomes(
  cohorts: ReadonlyMap<string, Cohort>,
  observedAccounts: ReadonlyMap<string, ReadonlyMap<string, number>>,
  signups: ReadonlyMap<string, number>,
  drafts: Draft[],
  payments: FirstPaymentEvidence[],
  now: number,
) {
  const counts = () => ({
    firstWebDrafts: 0,
    firstChromeDrafts: 0,
    firstSubscriptionPayments: 0,
    firstPackPayments: 0,
    paidReturningSellers: 0,
  });
  const arms = { a: counts(), b: counts() };
  const coverage = { ambiguousAccounts: 0, newDraftersWithoutCohort: 0 };
  const converted = new Set<string>();
  const draftsByUser = new Map<string, Draft[]>();
  const seen = new Set<string>();
  for (const draft of drafts.sort((a, b) => a.time - b.time)) {
    const key = JSON.stringify([draft.userId, draft.client, draft.requestId]);
    if (seen.has(key)) continue;
    seen.add(key);
    const list = draftsByUser.get(draft.userId) || [];
    list.push(draft);
    draftsByUser.set(draft.userId, list);
  }
  const firstPayments = new Map<string, FirstPaymentEvidence>();
  for (const payment of payments) {
    if (payment.time < (firstPayments.get(payment.userId)?.time ?? Infinity))
      firstPayments.set(payment.userId, payment);
  }

  for (const [user, signup] of signups) {
    const userDrafts = draftsByUser.get(user) || [];
    const clients = observedAccounts.get(user);
    if (!clients || clients.size !== 1) {
      if (clients?.size) coverage.ambiguousAccounts++;
      else if (userDrafts.length) coverage.newDraftersWithoutCohort++;
      continue;
    }
    const [browser, linkedAt] = clients.entries().next().value!;
    const cohort = cohorts.get(browser)!;
    const end = Math.min(now, cohort.time + 7 * DAY);
    if (signup < cohort.time || signup > end) continue;

    const metrics = arms[cohort.variant];
    const first = userDrafts[0];
    const firstDraft =
      first && first.time >= Math.max(signup, linkedAt) && first.time <= end
        ? first
        : null;
    if (firstDraft) {
      if (firstDraft.client === "mobile_web") metrics.firstWebDrafts++;
      else metrics.firstChromeDrafts++;
      converted.add(browser);
    }
    const payment = firstPayments.get(user);
    if (
      !payment ||
      payment.time < Math.max(signup, linkedAt) ||
      payment.time > end
    )
      continue;
    if (payment.kind === "subscription") metrics.firstSubscriptionPayments++;
    else metrics.firstPackPayments++;
    if (firstDraft) {
      const firstPaidDay = Math.floor(
        Math.max(firstDraft.time, payment.time) / DAY,
      );
      if (
        userDrafts.some(
          (draft) =>
            draft.time <= end && Math.floor(draft.time / DAY) > firstPaidDay,
        )
      )
        metrics.paidReturningSellers++;
    }
  }

  return { arms, coverage, converted };
}
