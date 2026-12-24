// This capability is never put into URLs, telemetry, account preferences or drafts.
const key = "autolister:guest-model:v1";
type Ticket = { token: string; expires: number; item: string; owner?: string };
function read(): Ticket | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "null");
    if (
      saved &&
      /^[a-f0-9]{64}$/.test(saved.token) &&
      saved.expires > Date.now()
    )
      return saved;
    if (saved) localStorage.removeItem(key);
  } catch {
    /* Browsers may deny site storage. Text generation stays independent. */
  }
}
export function clearGuestModel(token: string) {
  if (read()?.token === token) localStorage.removeItem(key);
}
export function guestModelToken(item: string) {
  const saved = read();
  return saved?.owner || saved?.item !== item ? undefined : saved?.token;
}
export function hasGuestModel(item: string) {
  return !!guestModelToken(item);
}
// Only the matching draft's completed auth or verified checkout can bind this ticket.
export function bindGuestModel(item: string, owner: string) {
  const ticket = read();
  if (ticket?.item === item && !ticket.owner) {
    try {
      localStorage.setItem(key, JSON.stringify({ ...ticket, owner }));
    } catch {
      return;
    }
  }
}
export function pendingModelLink(owner: string) {
  const ticket = read();
  return ticket?.owner === owner ? ticket.token : undefined;
}
export async function guestModelRequest(
  item: string,
  method = "GET",
  body?: object,
) {
  const payload =
    method === "GET"
      ? { action: "get" }
      : method === "PATCH"
        ? { action: "enable", ...body }
        : body;
  let token = guestModelToken(item);
  const empty = { model: null, enabled: false, listingPhotosAvailable: true };
  const create =
    method === "POST" && body && "action" in body && body.action === "create";
  if (!token) {
    if (method === "GET") return empty;
    if (!item || !create || read()?.owner)
      throw new Error("Your model could not be loaded. Try again.");
    token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    localStorage.setItem(
      key,
      JSON.stringify({ token, item, expires: Date.now() + 86400000 }),
    );
  }
  const res = await fetch("/api/guest-model", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Autolister-Model": token,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
    redirect: "error",
    cache: "no-store",
    credentials: "same-origin",
  });
  if (!res.ok) {
    if (res.status === 404 || (create && res.status === 429))
      clearGuestModel(token);
    if (res.status === 404 && method === "GET") return empty;
    throw Object.assign(new Error("guest_model_unavailable"), {
      status: res.status,
    });
  }
  return await res.json();
}
