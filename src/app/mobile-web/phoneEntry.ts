import { uiText } from "./ui";
import { fetchMobileJson } from "./api";

type Mode = "single" | "batch";
interface PhoneFiles {
  status: string;
  complete: boolean;
  files: Array<{ name: string; url: string; order: number }>;
  count: number;
  expectedCount: number | null;
}
interface QrCode {
  addData(value: string): void;
  make(): void;
  createDataURL(cellSize: number, margin: number): string;
}
let qrLibrary: Promise<void> | undefined;
function loadQrLibrary() {
  if (!qrLibrary)
    qrLibrary = new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/app/vendor/qrcode.min.js";
      script.onload = () => resolve();
      script.onerror = () => {
        script.remove();
        qrLibrary = undefined;
        reject(new Error(uiText("Could not load the QR code. Try again.")));
      };
      document.head.append(script);
    });
  return qrLibrary;
}

/** Reuses the extension's QR capability session. Never puts account credentials in the link. */
export function mountPhoneEntry(
  root: HTMLElement,
  receive: (files: File[], batch: boolean) => Promise<void>,
) {
  const desktop = window.matchMedia("(min-width: 768px)");
  let desired: Mode | null = null;
  let activeMode: Mode | null = null;
  let sessionId: string | undefined;
  let link = "";
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let request: AbortController | undefined;
  let receiving = false;
  let disposed = false;
  const pane = (mode: Mode) =>
    root.querySelector<HTMLElement>(`[data-phone-upload="${mode}"]`)!;
  const status = (mode: Mode, text: string, retry = false) => {
    pane(mode).querySelector<HTMLElement>("[data-phone-status]")!.textContent =
      text;
    pane(mode).querySelector<HTMLElement>("[data-phone-retry]")!.hidden =
      !retry;
  };
  const cleanup = (id: string, cancelled = true) =>
    fetchMobileJson(
      `/api/phone-upload?action=cleanup&v=2&sessionId=${id}${cancelled ? "&reason=cancelled" : ""}`,
      { method: "POST" },
    ).catch(() => {});
  const stop = () => {
    revision++;
    clearTimeout(timer);
    request?.abort();
    if (sessionId) void cleanup(sessionId);
    sessionId = undefined;
    activeMode = null;
    link = "";
  };
  const poll = async (mode: Mode, id: string, intent: number) => {
    if (disposed || intent !== revision) return;
    request = new AbortController();
    try {
      const result = await fetchMobileJson<PhoneFiles>(
        `/api/phone-upload?v=2&includeUrls=1&sessionId=${id}`,
        { signal: request.signal },
      );
      if (intent !== revision || disposed) return;
      if (["expired", "cancelled"].includes(result.status)) {
        sessionId = undefined;
        throw new Error(uiText("This QR code has expired. Create a new one."));
      }
      const ordered = [...result.files].sort((a, b) => a.order - b.order);
      const waveReady =
        Number.isSafeInteger(result.expectedCount) &&
        result.expectedCount! > 0 &&
        result.count === result.expectedCount &&
        ordered.length === result.expectedCount &&
        ordered.every((file, index) => file.order === index);
      if (result.complete || waveReady) {
        if (
          !result.files.length ||
          result.files.length > (mode === "batch" ? 100 : 10)
        )
          throw new Error(
            uiText("Choose fewer photos on your phone and try again."),
          );
        status(mode, uiText("Receiving your photos…"));
        const files = await Promise.all(
          ordered.map(async (file) => {
            const response = await fetch(file.url, {
              signal: request!.signal,
            });
            if (!response.ok)
              throw new Error(
                uiText("Could not receive your photos. Try again."),
              );
            const blob = await response.blob();
            return new File([blob], file.name, {
              type: blob.type || "image/jpeg",
            });
          }),
        );
        if (intent !== revision || disposed) return;
        if (!result.complete) {
          // The v2 phone page leaves completion to the receiving computer.
          // Confirm this exact wave before importing or retiring its storage.
          const confirmed = await fetchMobileJson<{ complete: boolean }>(
            `/api/phone-upload?action=complete&v=2&sessionId=${id}&expectedCount=${result.expectedCount}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                expectedCount: result.expectedCount,
                orders: ordered.map((file) => file.order),
              }),
              signal: request.signal,
            },
          );
          if (intent !== revision || disposed) return;
          if (!confirmed.complete) {
            timer = setTimeout(() => void poll(mode, id, intent), 2500);
            return;
          }
        }
        receiving = true;
        await receive(files, mode === "batch");
        sessionId = undefined;
        await cleanup(id, false);
        activeMode = null;
        receiving = false;
        reconcile();
        return;
      }
      status(
        mode,
        result.status === "uploading"
          ? uiText("Photos are uploading…")
          : uiText("Scan to take or choose photos."),
      );
      timer = setTimeout(() => void poll(mode, id, intent), 2500);
    } catch (error) {
      receiving = false;
      if (intent !== revision || disposed) return;
      status(
        mode,
        error instanceof Error
          ? error.message
          : uiText("Could not connect. Try again."),
        true,
      );
    }
  };
  const start = async (mode: Mode) => {
    activeMode = mode;
    const intent = ++revision;
    const id = crypto.randomUUID();
    sessionId = id;
    request = new AbortController();
    const qr = pane(mode).querySelector<HTMLElement>("[data-phone-qr]")!;
    qr.setAttribute("aria-busy", "true");
    qr.replaceChildren(
      Object.assign(document.createElement("span"), {
        className: "draft-qr-placeholder",
      }),
    );
    pane(mode).querySelector<HTMLElement>("[data-phone-copy]")!.hidden = true;
    status(mode, uiText("Preparing QR code…"));
    try {
      await fetchMobileJson(
        `/api/phone-upload?action=open&v=2&mode=${mode}&sessionId=${id}`,
        {
          method: "POST",
          signal: request.signal,
        },
      );
      await loadQrLibrary();
      if (intent !== revision || disposed) {
        void cleanup(id);
        return;
      }
      const url = new URL("/phone-upload/", window.location.origin);
      url.searchParams.set("s", id);
      url.searchParams.set("v", "2");
      if (mode === "batch") url.searchParams.set("mode", "batch");
      link = url.href;
      const code = (
        window as unknown as {
          qrcode: (version: number, level: string) => QrCode;
        }
      ).qrcode(0, "M");
      code.addData(link);
      code.make();
      const image = document.createElement("img");
      image.src = code.createDataURL(4, 16);
      image.alt = uiText("Scan to add photos from your phone");
      qr.replaceChildren(image);
      pane(mode).querySelector<HTMLElement>("[data-phone-copy]")!.hidden =
        false;
      void poll(mode, id, intent);
    } catch (error) {
      if (intent !== revision || disposed) return;
      void cleanup(id);
      sessionId = undefined;
      status(
        mode,
        error instanceof Error
          ? error.message
          : uiText("Could not create QR code. Try again."),
        true,
      );
    } finally {
      if (intent === revision) qr.setAttribute("aria-busy", "false");
    }
  };
  function reconcile() {
    if (disposed || receiving) return;
    const next = desktop.matches ? desired : null;
    if (next === activeMode) return;
    stop();
    if (next) void start(next);
  }
  const click = async (event: Event) => {
    const target = event.target as HTMLElement;
    const current = target.closest<HTMLElement>("[data-phone-upload]");
    const mode = current?.dataset.phoneUpload as Mode | undefined;
    if (!mode || mode !== activeMode) return;
    if (target.closest("[data-phone-retry]")) {
      status(mode, uiText("Reconnecting…"));
      if (sessionId) void poll(mode, sessionId, revision);
      else {
        stop();
        void start(mode);
      }
    }
    if (target.closest("[data-phone-copy]")) {
      try {
        await navigator.clipboard.writeText(link);
        status(mode, uiText("Link copied"));
      } catch {
        const field = document.createElement("input");
        field.readOnly = true;
        field.value = link;
        field.setAttribute("aria-label", uiText("Phone upload link"));
        current!.querySelector("[data-phone-status]")!.replaceChildren(field);
        field.focus();
        field.select();
      }
    }
  };
  root.addEventListener("click", click);
  desktop.addEventListener("change", reconcile);
  return {
    update(mode: Mode | null) {
      desired = mode;
      reconcile();
    },
    dispose() {
      disposed = true;
      stop();
      root.removeEventListener("click", click);
      desktop.removeEventListener("change", reconcile);
    },
  };
}
