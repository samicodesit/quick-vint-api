const PENDING_KEY = "autolister:photo-first:pending:v1";
const INTENT_KEY = "autolister:photo-first:signin:v1";
export function isPhotoFirstEntryEligible(url: URL) {
  try {
    return (
      !url.searchParams.has("signin") &&
      !url.searchParams.has("plans") &&
      !url.searchParams.has("checkout") &&
      !url.hash &&
      !window.opener &&
      !sessionStorage.getItem("autolister.session-restored.v1")
    );
  } catch {
    return false;
  }
}

export function photoFirstPendingHint() {
  try {
    return localStorage.getItem(PENDING_KEY);
  } catch {
    return null;
  }
}

export function setPhotoFirstPendingHint(id: string | null) {
  if (id) {
    sessionStorage.setItem(INTENT_KEY, id);
    localStorage.setItem(PENDING_KEY, id);
  } else {
    localStorage.removeItem(PENDING_KEY);
    sessionStorage.removeItem(INTENT_KEY);
  }
}

export function photoFirstIntentInTab() {
  try {
    const id = photoFirstPendingHint();
    return Boolean(id && sessionStorage.getItem(INTENT_KEY) === id);
  } catch {
    return false;
  }
}
