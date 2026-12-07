// Keep the fixed batch destination through sign-in. Email links can open a
// second tab, so bind that hint to the address used for sign-in and expire it.
function pendingReturn(email?: string): [Storage, string] {
  return email
    ? [localStorage, "autolister:batch-return:" + email.trim().toLowerCase()]
    : [sessionStorage, "autolister:batch-return"];
}

export function rememberBatchReturn(email?: string): void {
  try {
    const [storage, key] = pendingReturn(email);
    if (window.location.hash === "#batch")
      storage.setItem(key, String(Date.now() + 60 * 60 * 1000));
    else storage.removeItem(key);
  } catch {
    // Sign-in remains available when browser storage is restricted.
  }
}

export function consumeBatchReturn(email?: string): string {
  try {
    const [storage, key] = pendingReturn(email);
    const expires = Number(storage.getItem(key));
    storage.removeItem(key);
    if (Date.now() < expires) return "/app?ref=home_batch#batch";
  } catch {
    // Fall back to the regular workspace.
  }
  return "/app";
}
