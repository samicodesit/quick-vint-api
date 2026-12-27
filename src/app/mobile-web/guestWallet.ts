import type { Session } from "@supabase/supabase-js";
import { getBrowserSession, guestWalletAuth } from "./auth";
import { validDraftId } from "./draftContracts";

type Interval = "once" | "monthly" | "annual";
type Choice = { id: string; mode?: Interval; itemId?: string; owner?: string };
type Pending = Choice & {
  requestId: string;
  previousSessionId?: string;
  address?: string;
  deviceKey: string;
  sessionId?: string;
  url?: string;
  activation?: Session;
  verified?: string;
  verifiedMember?: string;
  returnedRequest?: string;
};
type Receipt = {
  owner: string;
  deviceKey: string;
  sessionId: string;
  mode?: Interval;
  checkoutEmail?: string;
};
type Settlement =
  | { status: "pending" | "expired" }
  | { status: "paid"; session: Session; itemId?: string };

const pendingKey = "autolister:guest-pack:pending:v1";
const walletKey = "autolister:guest-pack:receipt:v1";
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const digest = async (value: string) =>
  hex(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
  );
const fail = (code = "unavailable"): never => {
  throw Object.assign(new Error(code), { code });
};

function validSession(id: unknown): id is string {
  return (
    typeof id === "string" &&
    (location.hostname === "autolister.app"
      ? /^cs_live_[a-zA-Z0-9]{1,220}$/
      : /^cs_test_[a-zA-Z0-9]{1,220}$/
    ).test(id)
  );
}

function checkoutUrl(value: unknown, sessionId: string): string {
  if (typeof value !== "string") return fail();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return fail();
  }
  if (
    url.origin !== "https://checkout.stripe.com" ||
    url.username ||
    url.password ||
    !["/c/pay/", "/g/pay/", "/pay/"].some(
      (prefix) => url.pathname === prefix + sessionId,
    )
  )
    return fail();
  return url.href;
}

function read(): Pending | null {
  const pending: Pending | null = JSON.parse(
    sessionStorage.getItem(pendingKey) || "null",
  );
  if (
    pending &&
    (!validChoice(pending.id, pending.mode) ||
      !/^[0-9a-f]{64}$/.test(pending.deviceKey) ||
      (pending.sessionId !== undefined && !validSession(pending.sessionId)))
  )
    return fail();
  return pending;
}
function save(pending: Pending) {
  const value = JSON.stringify(pending);
  sessionStorage.setItem(pendingKey, value);
  if (sessionStorage.getItem(pendingKey) !== value) fail();
}
export function readGuestPack() {
  try {
    const pending = read();
    if (!pending?.sessionId) return null;
    const { id, owner, itemId, requestId } = pending;
    return {
      id,
      owner,
      itemId,
      requestId,
      mode: pending.mode ?? "once",
      ...(pending.returnedRequest === requestId && requestId
        ? { returning: true }
        : {}),
    };
  } catch {
    return null;
  }
}

// Keep only the exact tab's return intent through a slow webhook or reload.
// The status check and claim still require server confirmation.
export function rememberGuestReturn(requestId: string) {
  try {
    const pending = read();
    if (pending?.sessionId && pending.requestId === requestId)
      save({ ...pending, returnedRequest: requestId });
  } catch {
    // A corrupt or inaccessible tab record must not block app startup.
  }
}

function localReceipt(): Receipt | null {
  try {
    const record: Receipt | null = JSON.parse(
      localStorage.getItem(walletKey) || "null",
    );
    return record &&
      typeof record.owner === "string" &&
      record.owner &&
      validSession(record.sessionId) &&
      /^[a-f0-9]{64}$/.test(record.deviceKey)
      ? record
      : null;
  } catch {
    return null;
  }
}
function receiptFor(owner: string) {
  const record = localReceipt();
  return record?.owner === owner ? record : null;
}
function wallet(owner: string) {
  const record = receiptFor(owner);
  return (record?.mode ?? "once") === "once" ? record : null;
}
export const canTopUpGuestPack = (owner: string) => !!wallet(owner);

function displayEmail(value: unknown) {
  return typeof value === "string" &&
    value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
    ? value
    : undefined;
}

// Display only. The checkout address never authenticates the buyer.
export function guestCheckoutEmail(session: Session | null) {
  return isGuest(session)
    ? displayEmail(receiptFor(session.user.id)?.checkoutEmail)
    : undefined;
}

export function clearGuestReceipt(owner: string) {
  try {
    if (receiptFor(owner)) localStorage.removeItem(walletKey);
  } catch {
    /* Don't prevent sign-out when storage is disabled. */
  }
}

function isGuest(session: Session | null, owner?: string): session is Session {
  return (
    !!session?.access_token &&
    !!session.refresh_token &&
    !!session.user?.id &&
    session.user.is_anonymous === true &&
    !session.user.email &&
    !session.user.phone &&
    (!owner || session.user.id === owner)
  );
}
async function account(owner?: string) {
  const session = await getBrowserSession();
  if (owner ? !isGuest(session, owner) : !!session)
    return fail("account_changed");
  return session;
}

async function post(body: Record<string, string | boolean>, token?: string) {
  const response = await fetch("/api/stripe/guest-checkout", {
    method: "POST",
    cache: "no-store",
    // Protected previews require the hosting provider's same-origin cookie.
    // The production API authenticates with the device proof or bearer alone.
    credentials:
      window.__AUTOLISTER_MOBILE_WEB_CONFIG__?.protectedPreview &&
      location.hostname.endsWith(".vercel.app")
        ? "same-origin"
        : "omit",
    redirect: "error",
    mode: "same-origin",
    signal: AbortSignal.timeout(20000),
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
  });
  const data: Record<string, unknown> = await response.json();
  if (!response.ok) {
    if (
      data?.code === "email_mismatch" ||
      data?.code === "purchase_exists" ||
      data?.code === "checkout_limited" ||
      data?.code === "payment_pending"
    )
      fail(data.code);
    if (response.status === 401 || data?.code === "device_mismatch")
      fail("account_changed");
    fail();
  }
  return data;
}

// Keep start, cancellation and settlement serialized across clicks and
// duplicate tabs. The backend independently enforces receipt uniqueness.
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(() =>
    navigator.locks ? navigator.locks.request(pendingKey, fn) : fn(),
  );
  queue = run.catch(() => {});
  return run;
}

async function check(sessionId: string) {
  const status = await post({ action: "status", sessionId });
  if (
    typeof status?.paid !== "boolean" ||
    typeof status.expired !== "boolean" ||
    typeof status.claimed !== "boolean" ||
    (status.expired && status.paid)
  )
    return fail();
  return status;
}

function validChoice(id: string, mode: Interval = "once") {
  return mode === "once"
    ? id === "credits_10" || id === "credits_30"
    : (mode === "annual" || mode === "monthly") &&
        (id === "starter" || id === "pro");
}

function reservation(
  { id, mode = "once", owner, itemId }: Choice,
  previous?: Receipt,
): Pending {
  if (!validChoice(id, mode) || (owner && (!previous || mode !== "once")))
    return fail();
  // Don't invite a payment without persistent storage for the return trip.
  const probe = pendingKey + ":probe";
  for (const storage of [localStorage, sessionStorage]) {
    storage.setItem(probe, "1");
    storage.removeItem(probe);
  }
  return {
    id,
    owner,
    itemId,
    mode,
    previousSessionId: previous?.sessionId,
    requestId: crypto.randomUUID(),
    deviceKey:
      previous?.deviceKey ?? hex(crypto.getRandomValues(new Uint8Array(32))),
  };
}

function purchase(p: Pending): Record<string, string | boolean> {
  const { id, requestId, deviceKey, mode = "once" } = p;
  return {
    requestId,
    deviceKey,
    ...(mode === "once"
      ? { checkoutType: "credit_pack", packId: id }
      : { checkoutType: "subscription", tier: id, interval: mode }),
  };
}

function attribution(
  itemId?: string,
  receipt?: string,
): Record<string, string> {
  return itemId && validDraftId(receipt) ? { draftReceipt: receipt } : {};
}

let revision = 0;
export function invalidateGuestExpress() {
  ++revision;
}
export async function prepareGuestExpress(choice: {
  id: string;
  mode: Interval;
  itemId?: string;
  draftReceipt?: string;
}) {
  // Recurring plans require a duplicate-subscription check before payment.
  if (choice.mode !== "once") return fail("invalid_choice");
  const current = ++revision;
  const p = reservation(choice);
  const checkReady = async () => {
    await account();
    if (current !== revision || read()) return fail("checkout_pending");
  };
  await checkReady();
  const data = await post({
    ...purchase(p),
    ...attribution(p.itemId, choice.draftReceipt),
    action: "start",
    direct: true,
    express: true,
  });
  await checkReady();
  const { sessionId, clientSecret, requestId } = data;
  if (
    !validSession(sessionId) ||
    typeof clientSecret !== "string" ||
    !clientSecret.startsWith(sessionId + "_secret_") ||
    requestId !== p.requestId
  )
    return fail();
  return {
    sessionId,
    clientSecret,
    requestId,
    activate: () =>
      exclusive(async () => {
        if (p.itemId) {
          const { pendingPhotoFirst } = await import("./photoFirstStorage.js");
          const item = await pendingPhotoFirst();
          if (
            item?.id !== p.itemId ||
            !item.result ||
            item.auth ||
            item.owner ||
            item.result.receipt !== choice.draftReceipt
          )
            return fail("account_changed");
        }
        await checkReady();
        // Never persist the client secret. Only a wallet confirmation takes the
        // checkout slot, so a failed wallet presentation leaves hosted Pay usable.
        save({ ...p, sessionId });
        ++revision;
      }),
  };
}

export function startGuestPack({
  id,
  mode = "once",
  itemId,
  owner,
  email,
  draftReceipt,
}: Choice & { email?: string; draftReceipt?: string }) {
  ++revision;
  return exclusive(async () => {
    if (!validChoice(id, mode)) return fail();
    const session = await account(owner);
    const previous = owner ? wallet(owner) : null;
    if (owner && (!previous || mode !== "once")) return fail("account_changed");
    const normalized =
      mode === "once" ? undefined : email?.trim().toLowerCase();
    if (
      mode !== "once" &&
      (!normalized ||
        normalized.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized))
    )
      return fail("invalid_email");
    const address = normalized ? await digest(normalized) : undefined;
    let pending = read();
    if (pending?.sessionId) {
      const status = await check(pending.sessionId);
      if (status.paid) return fail("already_paid");
      if (status.expired) {
        sessionStorage.removeItem(pendingKey);
        pending = null;
      }
    }
    if (
      pending &&
      (pending.address !== address ||
        (pending.mode ?? "once") !== mode ||
        (pending.sessionId && !pending.url) ||
        pending.id !== id ||
        pending.owner !== owner ||
        pending.itemId !== itemId)
    ) {
      if (pending.sessionId) return fail("checkout_pending");
      pending = null;
    }
    if (!pending) {
      pending = reservation({ id, owner, itemId, mode }, previous ?? undefined);
      pending.address = address;
      // A lost response must retry the exact same request and device proof.
      save(pending);
    }
    if (pending.previousSessionId !== previous?.sessionId)
      return fail("account_changed");
    if (!pending.sessionId) {
      const { requestId } = pending;
      const data = await post(
        previous
          ? {
              ...purchase(pending),
              action: "topup",
              previousSessionId: previous.sessionId,
            }
          : {
              ...purchase(pending),
              action: "start",
              direct: true,
              ...attribution(pending.itemId, draftReceipt),
              ...(normalized ? { email: normalized } : {}),
            },
        session?.access_token,
      );
      if (
        !validSession(data?.sessionId) ||
        data.sessionId === previous?.sessionId
      )
        return fail();
      // Another tab may have reserved this exact top-up first. Match the
      // original request referenced by Stripe's success and cancel URLs.
      if (data.requestId !== undefined) {
        if (
          typeof data.requestId !== "string" ||
          !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(
            data.requestId,
          ) ||
          (!previous && data.requestId !== requestId)
        )
          return fail();
        pending.requestId = data.requestId;
      }
      pending.url = checkoutUrl(data.url, data.sessionId);
      pending.sessionId = data.sessionId;
      save(pending);
    }
    await account(owner);
    return checkoutUrl(pending.url, pending.sessionId);
  });
}

// Invoke only on a deliberate Stripe cancel return. A delayed payment is
// still payable until the backend confirms Stripe expired the unpaid order.
export function cancelGuestPack() {
  return exclusive(async () => {
    const p = read();
    if (!p?.sessionId) return true;
    const result = await post({
      action: "cancel",
      sessionId: p.sessionId,
      deviceKey: p.deviceKey,
    });
    if (result?.expired !== true) return false;
    sessionStorage.removeItem(pendingKey);
    return true;
  });
}

async function activate(p: Pending): Promise<Session> {
  const previous = p.activation;
  if (
    previous &&
    (previous.expires_at || 0) * 1000 > Date.now() + 30000 &&
    isGuest(previous)
  )
    return previous;
  const auth = guestWalletAuth(true);
  const { data, error } = previous
    ? await auth.refreshSession({ refresh_token: previous.refresh_token })
    : await auth.signInAnonymously({
        options: { data: { pack_proof: await digest(p.deviceKey) } },
      });
  if (error || !isGuest(data.session, previous?.user.id)) return fail();
  p.activation = data.session;
  // A lost claim response must never mint another identity.
  save(p);
  return data.session;
}

function isVerified(session: Session | null): session is Session {
  return (
    !!session?.access_token &&
    !session.user.is_anonymous &&
    !!session.user.email_confirmed_at &&
    !!session.user.email
  );
}

export function settleGuestPack(memberReturn?: {
  requestId: string;
  owner: string;
}): Promise<Settlement> {
  return exclusive<Settlement>(async () => {
    const p = read();
    if (!p?.sessionId) return { status: "expired" };
    const { sessionId, deviceKey } = p;
    const state = await check(sessionId);
    if (state.expired) {
      sessionStorage.removeItem(pendingKey);
      return { status: "expired" };
    }
    if (!state.paid) return { status: "pending" };
    let session = await getBrowserSession();
    // A verified sign-in can finish in another tab during checkout. Only a
    // server-confirmed claim of this exact order may resume its local photos.
    if (memberReturn) {
      if (
        p.requestId !== memberReturn.requestId ||
        !isVerified(session) ||
        session.user.id !== memberReturn.owner
      )
        return fail("account_changed");
      const result = await post(
        { action: "claim", sessionId },
        session.access_token,
      ).catch((error) => {
        if (error?.code === "payment_pending") return null;
        throw error;
      });
      if (!result) return { status: "pending" };
      const current = await getBrowserSession();
      if (
        result.claimed !== true ||
        !isVerified(current) ||
        current.user.id !== session.user.id ||
        current.user.email !== session.user.email
      )
        return fail("account_changed");
      p.verifiedMember = current.user.id;
      delete p.activation;
      delete p.url;
      save(p);
      return { status: "paid", session: current, itemId: p.itemId };
    }
    const install = !session;
    if (session) {
      const owner = p.owner || p.verified || p.activation?.user.id;
      if (!owner || !isGuest(session, owner)) return fail("account_changed");
      // Never regress a later wallet receipt from an older checkout tab.
      const current = wallet(owner);
      if (
        current &&
        current.sessionId !== p.previousSessionId &&
        current.sessionId !== sessionId
      )
        return fail("account_changed");
    } else {
      if (p.owner || (state.claimed && !p.activation))
        return fail("account_changed");
      session = await activate(p);
      await account();
    }
    const result = await post(
      { action: "claim", sessionId, deviceKey },
      session.access_token,
    ).catch((error) => {
      if (error?.code === "payment_pending") return null;
      throw error;
    });
    if (result === null) return { status: "pending" };
    if (result.claimed !== true) return fail();
    p.verified = session.user.id;
    save(p);
    if (install) {
      await account();
      const { data, error } = await guestWalletAuth().setSession({
        access_token: session.access_token,
        refresh_token: session.refresh_token,
      });
      if (error || !isGuest(data.session, p.verified)) return fail();
    }
    session = await account(p.verified);
    if (!session) return fail("account_changed");
    localStorage.setItem(
      walletKey,
      JSON.stringify({
        owner: p.verified,
        deviceKey,
        sessionId,
        mode: p.mode ?? "once",
        checkoutEmail:
          displayEmail(result.checkoutEmail) ??
          (p.owner ? receiptFor(p.owner)?.checkoutEmail : undefined),
      }),
    );
    delete p.activation;
    delete p.url;
    save(p);
    return { status: "paid", session, itemId: p.itemId };
  });
}

export function finishGuestPack(owner?: string) {
  const p = read();
  if (
    (owner && p?.verifiedMember === owner) ||
    (p?.verified &&
      (p.mode === "monthly" ||
        p.mode === "annual" ||
        wallet(p.verified)?.sessionId === p.sessionId))
  )
    sessionStorage.removeItem(pendingKey);
}

// A fresh verified sign-in may recover by email. A session restored in the
// background can only move this browser's own matching paid receipt.
export function recoverWebPacks(
  session: Session,
  restored = false,
): Promise<boolean> {
  if (!isVerified(session)) return Promise.resolve(false);
  return exclusive(async () => {
    const matches = (value: Session | null) =>
      isVerified(value) &&
      value.user.id === session.user.id &&
      value.user.email === session.user.email;
    const receipt = restored ? localReceipt() : null;
    if (
      restored &&
      (!receipt ||
        !receipt.checkoutEmail ||
        displayEmail(receipt.checkoutEmail)?.toLowerCase() !==
          session.user.email?.trim().toLowerCase())
    )
      return false;
    const current = await getBrowserSession();
    if (!current || !matches(current)) return false;
    const result = await post(
      { action: "claim", ...(receipt ? { sessionId: receipt.sessionId } : {}) },
      current.access_token,
    );
    if (result?.claimed !== true || !matches(await getBrowserSession()))
      return false;
    if (receipt && receiptFor(receipt.owner)?.sessionId === receipt.sessionId)
      clearGuestReceipt(receipt.owner);
    return true;
  });
}
