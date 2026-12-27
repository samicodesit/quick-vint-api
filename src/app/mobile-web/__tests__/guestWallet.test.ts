import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  startGuestPack,
  prepareGuestExpress,
  invalidateGuestExpress,
  readGuestPack,
  rememberGuestReturn,
  recoverWebPacks,
  settleGuestPack,
  finishGuestPack,
  canTopUpGuestPack,
  cancelGuestPack,
  guestCheckoutEmail,
  clearGuestReceipt,
} from "../guestWallet";
import {
  getBrowserSession,
  refreshBrowserSession,
  signOutBrowser,
} from "../auth";
const sdk = vi.hoisted(() => ({
  member: vi.fn(),
  create: vi.fn(),
  activate: vi.fn(),
  refresh: vi.fn(),
  signOut: vi.fn(),
}));
const walletKey = "autolister:guest-wallet:session:v1";
vi.mock("@supabase/supabase-js", () => ({
  createClient: (
    _: string,
    _key: string,
    options: {
      auth: {
        persistSession: boolean;
        detectSessionInUrl: boolean;
        storageKey?: string;
      };
    },
  ) => {
    const { storageKey, persistSession, detectSessionInUrl } = options.auth;
    if (!storageKey) return { auth: { getSession: sdk.member } };
    if (detectSessionInUrl) throw Error("unexpected redirect session");
    if (!persistSession) return { auth: { signInAnonymously: sdk.create } };
    if (storageKey !== walletKey) throw Error("unexpected session store");
    return {
      auth: {
        getSession: async () => ({
          data: {
            session: JSON.parse(localStorage.getItem(walletKey) || "null"),
          },
        }),
        setSession: sdk.activate,
        refreshSession: sdk.refresh,
        signOut: sdk.signOut,
      },
    };
  },
}));
function storage() {
  const m = new Map<string, string>();
  return {
    setItem: (k: string, v: string) => m.set(k, v),
    getItem: (k: string) => m.get(k) ?? null,
    removeItem: (k: string) => m.delete(k),
    dump: () => [...m.values()].join(""),
  };
}
const guest = {
  user: { id: "guest-id", is_anonymous: true },
  access_token: "guest-access",
  refresh_token: "guest-refresh",
  expires_at: Math.floor(Date.now() / 1000) + 3600,
};
const member = {
  user: { id: "seller", email: "member@example.com" },
  access_token: "member-token",
};
const verified = {
  ...member,
  user: {
    ...member.user,
    is_anonymous: false,
    email_confirmed_at: new Date().toISOString(),
  },
} as unknown as import("@supabase/supabase-js").Session;
const choice = {
  id: "credits_10",
  mode: "once",
  itemId: "batch-1",
} as const;
const order = (id = "cs_live_first") => ({
  sessionId: id,
  url: "https://checkout.stripe.com/c/pay/" + id + "#redirect",
});
const unpaid = { paid: false, expired: false, claimed: false };
const paid = { ...unpaid, paid: true };
const request = vi.fn();
const body = (n: number) => JSON.parse(request.mock.calls[n][1].body);
const respond = (...values: unknown[]) =>
  values.forEach((value) =>
    request.mockResolvedValueOnce(Response.json(value)),
  );
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("location", new URL("https://autolister.app/app"));
  vi.stubGlobal("window", {
    get localStorage() {
      return globalThis.localStorage;
    },
    __AUTOLISTER_MOBILE_WEB_CONFIG__: {
      supabaseUrl: "https://test.supabase.co",
      supabaseAnonKey: "anon",
    },
  });
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("sessionStorage", storage());
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("fetch", request);
  sdk.member.mockResolvedValue({ data: { session: null } });
  sdk.create.mockResolvedValue({ data: { session: guest } });
  sdk.activate.mockImplementation(async () => {
    localStorage.setItem(walletKey, JSON.stringify(guest));
    return { data: { session: guest } };
  });
  sdk.signOut.mockImplementation(async () => {
    localStorage.removeItem(walletKey);
    return {};
  });
  sdk.refresh.mockResolvedValue({ data: { session: guest } });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it("attributes direct purchases to a completed draft without persisting the receipt or treating it as login", async () => {
  const draftReceipt = crypto.randomUUID();
  request.mockImplementationOnce(async (_: string, init: RequestInit) =>
    Response.json({
      sessionId: "cs_live_first",
      requestId: JSON.parse(String(init.body)).requestId,
      clientSecret: "cs_live_first_secret_example",
    }),
  );
  await prepareGuestExpress({ ...choice, draftReceipt });
  expect(body(0)).toMatchObject({
    action: "start",
    express: true,
    draftReceipt,
  });
  respond(order(), paid, { claimed: true, checkoutEmail: member.user.email });
  await startGuestPack({ ...choice, draftReceipt });
  expect(body(1)).toMatchObject({
    action: "start",
    direct: true,
    draftReceipt,
  });
  const settled = await settleGuestPack();
  if (settled.status !== "paid") throw Error();
  expect(guestCheckoutEmail(settled.session)).toBe(member.user.email);
  expect(guestCheckoutEmail(verified)).toBeUndefined();
  expect(
    guestCheckoutEmail({
      ...settled.session,
      user: { ...settled.session.user, id: "another" },
    }),
  ).toBeUndefined();
  expect(settled.session.user.email).toBeUndefined();
  expect(JSON.stringify([body(2), body(3), readGuestPack()])).not.toContain(
    draftReceipt,
  );
  expect(
    sessionStorage.getItem("autolister:guest-pack:pending:v1"),
  ).not.toContain(draftReceipt);
  clearGuestReceipt(guest.user.id);
  expect(guestCheckoutEmail(settled.session)).toBeUndefined();
});

it("only recovers a matching paid device receipt on a restored session and coalesces repeated restores", async () => {
  respond(order(), paid, { claimed: true, checkoutEmail: member.user.email });
  await startGuestPack({ ...choice, draftReceipt: "bad" });
  expect(body(0)).not.toHaveProperty("draftReceipt");
  await settleGuestPack();
  finishGuestPack();
  const unrelated = {
    ...verified,
    user: { ...verified.user, email: "other@example.test" },
  };
  sdk.member.mockResolvedValue({ data: { session: unrelated } });
  expect(await recoverWebPacks(unrelated, true)).toBe(false);
  expect(request).toHaveBeenCalledTimes(3);
  sdk.member.mockResolvedValue({ data: { session: verified } });
  respond({ claimed: true });
  expect(
    await Promise.all([
      recoverWebPacks(verified, true),
      recoverWebPacks(verified, true),
    ]),
  ).toEqual([true, false]);
  expect(body(3)).toEqual({ action: "claim", sessionId: order().sessionId });
  expect(request.mock.calls[3][1].headers.Authorization).toBe(
    "Bearer member-token",
  );
  expect(request).toHaveBeenCalledTimes(4);
});

it("resumes only the exact order when a verified member signs in during Stripe checkout", async () => {
  const draftReceipt = crypto.randomUUID();
  respond(order(), paid, paid, { claimed: true });
  await startGuestPack({
    id: "pro",
    mode: "monthly",
    itemId: choice.itemId,
    email: member.user.email,
    draftReceipt,
  });
  expect(body(0).draftReceipt).toBe(draftReceipt);
  const requestId = body(0).requestId;
  sdk.member.mockResolvedValue({ data: { session: verified } });
  await expect(
    settleGuestPack({ requestId: "stale", owner: verified.user.id }),
  ).rejects.toThrow("account_changed");
  expect(await settleGuestPack({ requestId, owner: verified.user.id })).toEqual(
    { status: "paid", itemId: choice.itemId, session: verified },
  );
  expect(body(3)).toEqual({ action: "claim", sessionId: order().sessionId });
  expect(request.mock.calls[3][1].headers.Authorization).toBe(
    "Bearer member-token",
  );
  expect(sdk.create).not.toHaveBeenCalled();
  expect(sdk.activate).not.toHaveBeenCalled();
  finishGuestPack("someone-else");
  expect(readGuestPack()).not.toBeNull();
  finishGuestPack(verified.user.id);
  expect(readGuestPack()).toBeNull();
});

it("ignores a damaged return marker without authorizing any order", () => {
  sessionStorage.setItem("autolister:guest-pack:pending:v1", "{");
  expect(() => rememberGuestReturn("stale")).not.toThrow();
  expect(readGuestPack()).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it("keeps the exact successful checkout return across a delayed webhook and reload", async () => {
  respond(order(), unpaid, paid, { claimed: true });
  await startGuestPack(choice);
  const requestId = body(0).requestId;
  const target = { requestId, owner: verified.user.id };
  rememberGuestReturn("stale");
  expect(readGuestPack()?.returning).toBeUndefined();
  rememberGuestReturn(requestId);
  sdk.member.mockResolvedValue({ data: { session: verified } });
  expect(await settleGuestPack(target)).toEqual({ status: "pending" });
  expect(readGuestPack()).toMatchObject({ requestId, returning: true });
  expect(await settleGuestPack(target)).toMatchObject({
    status: "paid",
    session: verified,
  });
  finishGuestPack(verified.user.id);
  expect(readGuestPack()).toBeNull();
});

it("keeps photos isolated and the order retryable when the checkout email differs", async () => {
  respond(order(), paid);
  await startGuestPack(choice);
  sdk.member.mockResolvedValue({ data: { session: verified } });
  request.mockResolvedValueOnce(
    Response.json({ code: "email_mismatch" }, { status: 403 }),
  );
  await expect(
    settleGuestPack({ requestId: body(0).requestId, owner: verified.user.id }),
  ).rejects.toThrow("email_mismatch");
  expect(sdk.create).not.toHaveBeenCalled();
  expect(sdk.activate).not.toHaveBeenCalled();
  expect(readGuestPack()?.itemId).toBe(choice.itemId);
});

it("preserves the original device and request after a lost response and only reopens the same purchase", async () => {
  request.mockRejectedValueOnce(Error("offline"));
  await expect(startGuestPack(choice)).rejects.toThrow("offline");
  expect(readGuestPack()).toBeNull();
  respond(order(), unpaid, unpaid, unpaid);
  expect(
    await Promise.all([startGuestPack(choice), startGuestPack(choice)]),
  ).toEqual([order().url, order().url]);
  expect(body(1)).toEqual(body(0));
  expect(body(0)).toEqual({
    action: "start",
    direct: true,
    checkoutType: "credit_pack",
    packId: "credits_10",
    requestId: expect.any(String),
    deviceKey: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(readGuestPack()).toEqual({
    id: choice.id,
    mode: "once",
    itemId: choice.itemId,
    requestId: body(0).requestId,
  });
  for (const change of [{ id: "credits_30" as const }, { itemId: "different" }])
    await expect(startGuestPack({ ...choice, ...change })).rejects.toThrow(
      "checkout_pending",
    );
  expect(
    request.mock.calls.every(
      ([url, options]) =>
        url === "/api/stripe/guest-checkout" &&
        options.credentials === "omit" &&
        options.redirect === "error" &&
        !options.headers.Authorization,
    ),
  ).toBe(true);
  expect(body(0)).not.toHaveProperty("email");
});

it.each(["monthly", "annual"] as const)(
  "checks out the exact %s tier and credits its isolated owner without enabling pack top-ups",
  async (mode) => {
    respond(order(), paid, { claimed: true });
    await startGuestPack({
      id: "pro",
      mode,
      itemId: "batch",
      email: " Buyer@example.com ",
    });
    expect(
      sessionStorage.getItem("autolister:guest-pack:pending:v1"),
    ).not.toContain("buyer@example.com");
    expect(body(0)).toEqual({
      requestId: expect.any(String),
      deviceKey: expect.any(String),
      action: "start",
      tier: "pro",
      interval: mode,
      email: "buyer@example.com",
      direct: true,
      checkoutType: "subscription",
    });
    expect(await settleGuestPack()).toMatchObject({
      status: "paid",
      itemId: "batch",
      session: guest,
    });
    finishGuestPack();
    expect(readGuestPack()).toBeNull();
    expect(canTopUpGuestPack(guest.user.id)).toBe(false);
    await expect(
      startGuestPack({ id: "credits_10", owner: guest.user.id }),
    ).rejects.toThrow("account_changed");
    await expect(startGuestPack({ id: "starter", mode })).rejects.toThrow(
      "account_changed",
    );
    expect(request).toHaveBeenCalledTimes(3);
  },
);

it("blocks recurring checkout before checking an email and never reuses a different address", async () => {
  const plan = { id: "starter", mode: "annual" } as const;
  await expect(startGuestPack(plan)).rejects.toThrow("invalid_email");
  await expect(prepareGuestExpress(plan)).rejects.toThrow("invalid_choice");
  expect(request).not.toHaveBeenCalled();
  respond(order(), unpaid, unpaid);
  const subscription = { ...plan, email: "seller@example.com" };
  await startGuestPack(subscription);
  await expect(
    startGuestPack({ ...plan, email: "other@example.com" }),
  ).rejects.toThrow("checkout_pending");
  await expect(startGuestPack(subscription)).resolves.toBe(order().url);
  expect(request).toHaveBeenCalledTimes(3);
});
it("keeps an Express intent in memory until confirmation and invalidates obsolete wallets", async () => {
  const setup = () =>
    request.mockImplementationOnce(async (_: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      return Response.json({
        sessionId: "cs_live_first",
        requestId: body.requestId,
        clientSecret: "cs_live_first_secret_example",
      });
    });
  setup();
  const previous = await prepareGuestExpress({
    id: "credits_10",
    mode: "once",
  });
  expect(readGuestPack()).toBeNull();
  invalidateGuestExpress();
  await expect(previous.activate()).rejects.toThrow("checkout_pending");
  setup();
  const current = await prepareGuestExpress({ id: "credits_30", mode: "once" });
  expect(readGuestPack()).toBeNull();
  expect(body(1)).toMatchObject({
    packId: "credits_30",
    checkoutType: "credit_pack",
    direct: true,
    express: true,
  });
  await current.activate();
  expect(readGuestPack()).toMatchObject({
    id: "credits_30",
    mode: "once",
    requestId: current.requestId,
  });
  expect(
    sessionStorage.getItem("autolister:guest-pack:pending:v1"),
  ).not.toContain(current.clientSecret);
  await expect(current.activate()).rejects.toThrow("checkout_pending");
  respond(paid, { claimed: true });
  expect(await settleGuestPack()).toMatchObject({
    status: "paid",
    session: guest,
  });
});
it("blocks Express if the account changed while the payment sheet was open", async () => {
  request.mockImplementationOnce(async (_: string, init: RequestInit) =>
    Response.json({
      sessionId: "cs_live_first",
      requestId: JSON.parse(String(init.body)).requestId,
      clientSecret: "cs_live_first_secret_example",
    }),
  );
  const order = await prepareGuestExpress({ id: "credits_30", mode: "once" });
  sdk.member.mockResolvedValue({ data: { session: member } });
  await expect(order.activate()).rejects.toThrow("account_changed");
  expect(readGuestPack()).toBeNull();
});
it("never activates on pending, and retains proof after an ambiguous cancellation", async () => {
  respond(order(), unpaid, { expired: false }, { expired: true });
  await startGuestPack(choice);
  expect(await settleGuestPack()).toEqual({ status: "pending" });
  expect(await cancelGuestPack()).toBe(false);
  expect(body(2)).toEqual({
    action: "cancel",
    deviceKey: body(0).deviceKey,
    sessionId: order().sessionId,
  });
  expect(readGuestPack()).toBeTruthy();
  expect(await cancelGuestPack()).toBe(true);
  expect(readGuestPack()).toBeNull();
  expect(sdk.create).not.toHaveBeenCalled();
});
it("binds only after confirmed claim and can retry a lost claim response and interrupted import", async () => {
  respond(order(), paid);
  request.mockRejectedValueOnce(Error("lost"));
  await startGuestPack(choice);
  await expect(settleGuestPack()).rejects.toThrow("lost");
  expect(sdk.activate).not.toHaveBeenCalled();
  expect(await getBrowserSession()).toBeNull();
  expect(body(2)).toEqual({
    action: "claim",
    sessionId: order().sessionId,
    deviceKey: body(0).deviceKey,
  });
  expect(request.mock.calls[2][1].headers.Authorization).toBe(
    "Bearer guest-access",
  );
  expect(sdk.create.mock.calls[0][0].options.data.pack_proof).toMatch(
    /^[a-f0-9]{64}$/,
  );
  expect(sdk.create.mock.calls[0][0].options.data.pack_proof).not.toBe(
    body(0).deviceKey,
  );
  const claimed = { ...paid, claimed: true };
  respond(claimed, { claimed: true }, claimed, { claimed: true });
  const result = await settleGuestPack();
  expect(result).toEqual({ status: "paid", itemId: "batch-1", session: guest });
  expect(await settleGuestPack()).toEqual(result);
  expect(sdk.activate).toHaveBeenCalledOnce();
  expect(sdk.create).toHaveBeenCalledOnce();
  expect(await refreshBrowserSession()).toEqual(guest);
  finishGuestPack();
  expect(readGuestPack()).toBeNull();
  expect(canTopUpGuestPack("guest-id")).toBe(true);
  expect(canTopUpGuestPack("other")).toBe(false);
  const original = crypto.randomUUID();
  respond(
    {
      ...order("cs_live_second"),
      url: "https://checkout.stripe.com/g/pay/cs_live_second",
      requestId: original,
    },
    paid,
    {
      claimed: true,
    },
  );
  await startGuestPack({ id: "credits_30", owner: "guest-id" });
  expect(readGuestPack()?.requestId).toBe(original);
  expect(body(7)).toEqual({
    action: "topup",
    checkoutType: "credit_pack",
    packId: "credits_30",
    requestId: expect.any(String),
    deviceKey: body(0).deviceKey,
    previousSessionId: order().sessionId,
  });
  expect(request.mock.calls[7][1].headers.Authorization).toBe(
    "Bearer guest-access",
  );
  expect(await settleGuestPack()).toMatchObject({
    status: "paid",
    session: guest,
  });
  finishGuestPack();
  respond(order("cs_live_third"));
  await startGuestPack({ id: "credits_10", owner: "guest-id" });
  expect(body(10).previousSessionId).toBe("cs_live_second");
  expect(sdk.create).toHaveBeenCalledOnce();
  await signOutBrowser();
  expect(await getBrowserSession()).toBeNull();
});
it("does not replace a member signing in during a claim", async () => {
  respond(order(), paid);
  request.mockImplementationOnce(async () => {
    sdk.member.mockResolvedValue({ data: { session: member } });
    return Response.json({ claimed: true });
  });
  await startGuestPack(choice);
  await expect(settleGuestPack()).rejects.toThrow("account_changed");
  expect(await getBrowserSession()).toEqual(member);
  expect(sdk.activate).not.toHaveBeenCalled();
  expect(canTopUpGuestPack("guest-id")).toBe(false);
});
it("does not make a new identity for a purchase claimed elsewhere", async () => {
  respond(order(), { ...paid, claimed: true });
  await startGuestPack(choice);
  await expect(settleGuestPack()).rejects.toThrow("account_changed");
  expect(sdk.create).not.toHaveBeenCalled();
});

it("recovers a verified member only, never by typed email or a pending tab receipt", async () => {
  const signedIn = {
    ...member,
    user: {
      ...member.user,
      is_anonymous: false,
      email_confirmed_at: new Date().toISOString(),
    },
  } as unknown as import("@supabase/supabase-js").Session;
  respond(order());
  await startGuestPack(choice);
  expect(await recoverWebPacks(signedIn)).toBe(false);
  sdk.member.mockResolvedValue({ data: { session: member } });
  expect(await recoverWebPacks(signedIn)).toBe(false);
  sdk.member.mockResolvedValue({ data: { session: signedIn } });
  expect(
    await recoverWebPacks({
      ...signedIn,
      user: { ...signedIn.user, is_anonymous: true },
    }),
  ).toBe(false);
  expect(request).toHaveBeenCalledOnce();
  respond({ claimed: true });
  expect(await recoverWebPacks(signedIn)).toBe(true);
  expect(body(1)).toEqual({ action: "claim" });
  expect(request.mock.calls[1][1].headers.Authorization).toBe(
    "Bearer member-token",
  );
  expect(readGuestPack()?.itemId).toBe(choice.itemId);
  request.mockImplementationOnce(async () => {
    sdk.member.mockResolvedValue({ data: { session: null } });
    return Response.json({ claimed: true });
  });
  expect(await recoverWebPacks(signedIn)).toBe(false);
  expect(sdk.create).not.toHaveBeenCalled();
});
it("rejects foreign, mismatched and sandbox checkouts and unpersistable purchases", async () => {
  respond(
    {
      ...order(),
      url: "https://checkout.stripe.com.example.org/c/pay/cs_live_first",
    },
    { ...order(), url: order("cs_live_other").url },
    order("cs_test_wrong"),
  );
  for (let i = 0; i < 3; i++)
    await expect(startGuestPack(choice)).rejects.toThrow();
  expect(readGuestPack()).toBeNull();
  vi.stubGlobal("sessionStorage", storage());
  vi.stubGlobal("localStorage", {
    setItem: () => {
      throw Error("blocked");
    },
  });
  await expect(startGuestPack(choice)).rejects.toThrow("blocked");
  expect(request).toHaveBeenCalledTimes(3);
});
