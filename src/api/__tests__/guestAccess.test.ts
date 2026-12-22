import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  enabled: vi.fn(),
  getUser: vi.fn(),
  from: vi.fn(),
  maybeSingle: vi.fn(),
}));
vi.mock("../../../utils/guestCheckout", () => ({
  localGuestCheckoutEnabled: mocks.enabled,
}));
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: { auth: { getUser: mocks.getUser }, from: mocks.from },
}));
import { getDirectUser } from "../../../utils/directUser";

const guest = { id: "buyer", is_anonymous: true };
const query = {
  select: vi.fn().mockReturnThis(),
  eq: vi.fn().mockReturnThis(),
  is: vi.fn().mockReturnThis(),
  not: vi.fn().mockReturnThis(),
  maybeSingle: mocks.maybeSingle,
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.enabled.mockReturnValue(true);
  mocks.getUser.mockResolvedValue({ data: { user: guest }, error: null });
  mocks.from.mockReturnValue(query);
  mocks.maybeSingle.mockResolvedValue({ data: null });
});

it("only an active guest checkout can use a fresh anonymous identity", async () => {
  expect((await getDirectUser("token")).data.user).toBeNull();
  expect(
    (await getDirectUser("token", { guestCheckout: true })).data.user,
  ).toEqual(guest);
  mocks.enabled.mockReturnValue(false);
  expect(
    (await getDirectUser("token", { guestCheckout: true })).data.user,
  ).toBeNull();
});
it("requires a retained paid claim for this anonymous UID", async () => {
  mocks.maybeSingle.mockResolvedValue({ data: { device_owner: guest.id } });
  expect((await getDirectUser("token")).data.user).toEqual(guest);
  expect(mocks.from).toHaveBeenCalledWith("guest_checkouts");
  expect(query.eq).toHaveBeenCalledWith("device_owner", guest.id);
  expect(query.eq).toHaveBeenCalledWith("claimed_by", guest.id);
  expect(query.not).toHaveBeenCalledWith("paid_at", "is", null);
  expect(query.not).toHaveBeenCalledWith("claimed_at", "is", null);
  expect(query.is).toHaveBeenCalledWith("released_at", null);
  mocks.maybeSingle.mockResolvedValue({ data: { device_owner: "other" } });
  expect((await getDirectUser("token")).data.user).toBeNull();
  mocks.maybeSingle.mockRejectedValue(new Error("offline"));
  expect((await getDirectUser("token")).data.user).toBeNull();
});
it("keeps ordinary account login independent from a device purchase", async () => {
  mocks.getUser.mockResolvedValue({ data: { user: { id: "member" } } });
  expect((await getDirectUser("token")).data.user?.id).toBe("member");
  expect(mocks.from).not.toHaveBeenCalled();
});
