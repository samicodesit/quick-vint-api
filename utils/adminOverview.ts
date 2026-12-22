import { supabase } from "./supabaseClient";

const hour = 3_600_000;
const day = 24 * hour;
const iso = (ms: number) => new Date(ms).toISOString();
const head = { count: "exact", head: true } as const;

type Result = { error: unknown; count: number | null };

async function exact(query: PromiseLike<Result>) {
  const { count, error } = await query;
  if (error || count == null) throw new Error("Count unavailable");
  return count;
}

// PostgREST may cap a page below the requested size. Only publish full totals.
async function rows<T>(
  page: (
    start: number,
    end: number,
  ) => PromiseLike<Result & { data: T[] | null }>,
) {
  const result: T[] = [];
  let total: number | null = null;
  do {
    const { data, error, count } = await page(
      result.length,
      result.length + 999,
    );
    if (error || !data || count == null || (total != null && count !== total))
      throw new Error("Incomplete overview");
    total = count;
    if (!data.length && total > result.length)
      throw new Error("Missing overview page");
    result.push(...data);
  } while (result.length < total);
  return result;
}

async function guestDrafts(now: number) {
  const attempts = await rows<{ started: string; state: string }>(
    (start, end) =>
      supabase
        .from("first_draft_attempts")
        .select("started,state", { count: "exact" })
        .gte("started", iso(now - 2 * day))
        .lt("started", iso(now))
        .order("started", { ascending: false })
        .order("receipt")
        .range(start, end),
  );
  const summary = {
    started: 0,
    previousStarted: 0,
    completed: 0,
    previousCompleted: 0,
    claimed: 0,
    pending: 0,
    failed: 0,
    hourly: Array<number>(24).fill(0),
    recent: [] as { at: string; state: string }[],
  };
  for (const { started, state } of attempts) {
    const at = Date.parse(started);
    const completed = state === "complete" || state === "claimed";
    if (at < now - day) {
      summary.previousStarted++;
      if (completed) summary.previousCompleted++;
      continue;
    }
    summary.started++;
    if (summary.recent.length < 10) summary.recent.push({ at: iso(at), state });
    if (state === "pending") summary.pending++;
    if (state === "failed") summary.failed++;
    // Claiming changes the state on the same successful draft.
    if (state === "claimed") summary.claimed++;
    if (completed) {
      summary.completed++;
      summary.hourly[Math.floor((at - (now - day)) / hour)]++;
    }
  }
  return summary;
}

async function memberDrafts(now: number) {
  // Both series bucket successful drafts by start time. The existing
  // (status, created_at) index keeps reads within this two-day window.
  const reservations = await rows<{ created_at: string; user_id: string }>(
    (start, end) =>
      supabase
        .from("generation_reservations")
        .select("created_at,user_id", { count: "exact" })
        .eq("status", "committed")
        .gte("created_at", iso(now - 2 * day))
        .lt("created_at", iso(now))
        .order("created_at")
        .order("id")
        .range(start, end),
  );
  const hourly = Array<number>(24).fill(0);
  const users = new Set<string>();
  let previousCompleted = 0;
  for (const { created_at, user_id } of reservations) {
    const at = Date.parse(created_at);
    if (at < now - day) {
      previousCompleted++;
      continue;
    }
    users.add(user_id);
    hourly[Math.floor((at - (now - day)) / hour)]++;
  }
  return {
    completed: reservations.length - previousCompleted,
    previousCompleted,
    active: users.size,
    hourly,
  };
}

async function lastDay(table: string, field: string, now: number) {
  const count = await exact(
    supabase
      .from(table)
      .select(field, head)
      .gte(field, iso(now - day))
      .lt(field, iso(now)),
  );
  return { count };
}

async function issuesInInbox(now: number) {
  // Match incident_list's open inbox, including acknowledged interruptions.
  const blocking = await exact(
    supabase
      .from("incident_groups")
      .select("severity", head)
      .eq("severity", "blocking")
      .in("status", ["open", "acknowledged"])
      .gte("last_seen", iso(now - day))
      .lt("last_seen", iso(now)),
  );
  return { blocking };
}

export async function getAdminOverview() {
  const now = Date.now();
  const unavailable = () => null;
  const [guest, members, signups, payments, issues] = await Promise.all([
    guestDrafts(now).catch(unavailable),
    memberDrafts(now).catch(unavailable),
    lastDay("profiles", "created_at", now).catch(unavailable),
    lastDay("guest_checkouts", "paid_at", now).catch(unavailable),
    issuesInInbox(now).catch(unavailable),
  ]);
  return { asOf: iso(now), guest, members, signups, payments, issues };
}
