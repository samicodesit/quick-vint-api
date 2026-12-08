import {
  createBrowserSupabaseClient,
  getBrowserSession,
  requestMagicLink,
  verifyEmailOtp,
} from "../mobile-web/auth";
import { signInReviewer } from "../mobile-web/reviewerAuth";
import { createDraftClient } from "../mobile-web/draftClient";
import {
  DEFAULT_DRAFT_SETTINGS,
  DRAFT_LIMITS,
  sourcePhotos,
  type Draft,
  type DraftPhoto,
} from "../mobile-web/draftContracts";
import {
  prepareMobileImage,
  revokeMobilePreview,
} from "../mobile-web/imagePreparation";

declare global {
  interface Window {
    shopify?: { idToken(): Promise<string> };
  }
}

type Item = { draft: Draft; productId?: string; error?: string };
type Receipt = { id: string; productId?: string };

const select = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const status = select<HTMLParagraphElement>("status");
const signin = select<HTMLElement>("sign-in");
const emailForm = select<HTMLFormElement>("email-form");
const codeForm = select<HTMLFormElement>("code-form");
const reviewerForm = select<HTMLFormElement>("reviewer-form");
const drafts = select<HTMLElement>("drafts");
const picker = select<HTMLInputElement>("photos");
const listing = select<HTMLOListElement>("items");
const generate = select<HTMLButtonElement>("generate");
const grouping = select<HTMLElement>("grouping");
const pool = select<HTMLDivElement>("photo-pool");
const group = select<HTMLButtonElement>("group");
const selection = select<HTMLSpanElement>("selection");
const batchItems = select<HTMLElement>("batch-items");
const batchHeading = select<HTMLHeadingElement>("batch-heading");
const items: Item[] = [];
const chosen = new Set<string>();
let ungrouped: DraftPhoto[] = [];
let shopDomain: string;
let client: ReturnType<typeof createDraftClient>;
let key: string;
let busy = false;

window.__AUTOLISTER_MOBILE_WEB_CONFIG__ = {
  supabaseUrl: document.querySelector<HTMLMetaElement>(
    'meta[name="autolister-auth-url"]',
  )!.content,
  supabaseAnonKey: document.querySelector<HTMLMetaElement>(
    'meta[name="autolister-auth-key"]',
  )!.content,
};

function show(message: string) {
  status.textContent = message;
  status.hidden = !message;
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function remember() {
  const values: Receipt[] = items.map(({ draft, productId }) => ({
    id: draft.id,
    productId,
  }));
  localStorage.setItem(key, JSON.stringify(values));
}

async function shopifyRequest<T>(data?: FormData): Promise<T> {
  const token = await window.shopify?.idToken();
  if (!token) throw new Error("Open AutoLister from Apps in Shopify Admin.");
  const response = await fetch("/api/shopify/drafts", {
    method: data ? "POST" : "GET",
    headers: { Authorization: "Bearer " + token },
    body: data,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(result.error || "Shopify could not complete this request.");
  return result as T;
}

function updateSelection() {
  const count = chosen.size;
  group.disabled = busy || !count || count > DRAFT_LIMITS.photos;
  selection.textContent =
    count > DRAFT_LIMITS.photos
      ? "Choose up to " + DRAFT_LIMITS.photos + " photos per item."
      : count + " selected";
}

function renderPool() {
  grouping.hidden = !ungrouped.length;
  pool.replaceChildren();
  for (const [index, photo] of ungrouped.entries()) {
    const tile = document.createElement("label");
    tile.className = "photo-tile";
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.checked = chosen.has(photo.id);
    toggle.disabled = busy;
    toggle.setAttribute("aria-label", "Photo " + (index + 1));
    const image = document.createElement("img");
    image.src = photo.url ?? "";
    image.alt = "";
    const mark = document.createElement("span");
    mark.className = "photo-mark";
    mark.setAttribute("aria-hidden", "true");
    toggle.addEventListener("change", () => {
      if (toggle.checked) chosen.add(photo.id);
      else chosen.delete(photo.id);
      updateSelection();
    });
    tile.append(toggle, image, mark);
    pool.append(tile);
  }
  updateSelection();
}

async function refreshPool() {
  const { imports } = await client.listDrafts();
  ungrouped = imports.filter((photo) => photo.status === "ready");
  const ready = new Set(ungrouped.map((photo) => photo.id));
  for (const id of chosen) if (!ready.has(id)) chosen.delete(id);
}

function editorUrl(productId: string) {
  return "https://" + shopDomain + "/admin/products/" + productId;
}

function render() {
  const remaining = items.filter((item) => !item.productId).length;
  picker.disabled = busy || items.length >= DRAFT_LIMITS.drafts;
  batchItems.hidden = !items.length;
  batchHeading.textContent = "Items (" + items.length + ")";
  generate.disabled = busy || remaining === 0;
  generate.hidden = !remaining && !busy;
  generate.textContent =
    "Generate " + remaining + (remaining === 1 ? " draft" : " drafts");
  renderPool();
  listing.replaceChildren();
  items.forEach((item, index) => {
    const row = document.createElement("li");
    row.className = "item";
    const photo = document.createElement("img");
    photo.alt = "";
    photo.src = sourcePhotos(item.draft.photos)[0]?.url ?? "";
    const details = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = item.draft.title || "Item " + (index + 1);
    const note = document.createElement("p");
    note.textContent =
      item.error ||
      (item.productId
        ? "Draft saved"
        : item.draft.photos.length +
          (item.draft.photos.length === 1 ? " photo" : " photos"));
    if (item.error) note.className = "error";
    details.append(title, note);
    row.append(photo, details);
    if (item.productId) {
      const open = document.createElement("a");
      open.href = editorUrl(item.productId);
      open.target = "_blank";
      open.rel = "noopener noreferrer";
      open.textContent = "Open draft";
      open.setAttribute(
        "aria-label",
        "Open " + title.textContent + " in Shopify",
      );
      row.append(open);
    } else if (
      !item.draft.title &&
      !["running", "pending"].includes(item.draft.operation_state)
    ) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "quiet";
      remove.textContent = "Ungroup";
      remove.setAttribute("aria-label", "Ungroup " + title.textContent);
      remove.disabled = busy;
      remove.addEventListener("click", async () => {
        if (busy) return;
        busy = true;
        render();
        try {
          const draft = await client.draftAction("detail", {
            draftId: item.draft.id,
          });
          const empty = await client.draftAction("group", {
            draftId: draft.id,
            expectedVersion: draft.version,
            photoIds: [],
            sourceVersions: {},
          });
          await client.draftAction("delete", {
            draftId: empty.id,
            expectedVersion: empty.version,
          });
          items.splice(items.indexOf(item), 1);
          remember();
          await refreshPool();
        } catch (error) {
          show(errorMessage(error, "This item could not be ungrouped."));
        } finally {
          busy = false;
          render();
        }
      });
      row.append(remove);
    }
    listing.append(row);
  });
}

async function openWorkspace(shop: string) {
  const session = await getBrowserSession();
  if (!session) {
    signin.hidden = false;
    show("");
    return;
  }
  signin.hidden = true;
  const scope = session.user.id + ":shopify:" + shop;
  key = "autolister:shopify:items:" + scope;
  client = createDraftClient(session.user.id, {
    storageScope: scope,
    marketplace: "shopify",
  });
  const saved = JSON.parse(localStorage.getItem(key) || "[]") as Receipt[];
  const restored = await Promise.all(
    saved.map(async ({ id, productId }) => {
      const draft = await client
        .draftAction("detail", { draftId: id })
        .catch(() => null);
      return draft
        ? {
            draft,
            productId: /^\d+$/.test(productId || "") ? productId : undefined,
          }
        : null;
    }),
  );
  for (const item of restored) if (item) items.push(item);
  await refreshPool();
  drafts.hidden = false;
  show("");
  render();
}

async function addPhotos(files: File[]) {
  if (!files.length || busy) return;
  if (files.length > DRAFT_LIMITS.importPhotos) {
    show("Choose up to " + DRAFT_LIMITS.importPhotos + " photos per upload.");
    return;
  }
  busy = true;
  render();
  show("Preparing photos…");
  const importId = crypto.randomUUID();
  try {
    for (const file of files) {
      const image = await prepareMobileImage(file);
      try {
        await client.uploadDraftPhoto(image.file, {
          photoId: crypto.randomUUID(),
          importId,
        });
      } finally {
        revokeMobilePreview(image.previewUrl);
      }
    }
    show("");
  } catch (error) {
    show(errorMessage(error, "These photos could not be prepared."));
  } finally {
    try {
      await refreshPool();
    } catch (error) {
      show(errorMessage(error, "The photo pool could not be refreshed."));
    } finally {
      busy = false;
      render();
    }
  }
}

async function groupPhotos() {
  if (group.disabled) return;
  busy = true;
  render();
  try {
    const draft = await client.draftAction("create", {
      photoIds: [...chosen],
      settings: {
        ...DEFAULT_DRAFT_SETTINGS,
        useEmojis: false,
        useHashtags: false,
      },
    });
    items.push({ draft });
    remember();
    chosen.clear();
    await refreshPool();
    show("");
  } catch (error) {
    show(errorMessage(error, "These photos could not be grouped."));
  } finally {
    busy = false;
    render();
  }
}

async function shopifyPhoto(photo: Blob) {
  const limit = 380_000;
  if (photo.size <= limit) return photo;
  const bitmap = await createImageBitmap(photo);
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This photo could not be resized.");
    for (const edge of [1100, 900, 720, 560]) {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const data = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.82),
      );
      if (data && data.size <= limit) return data;
    }
  } finally {
    bitmap.close();
  }
  throw new Error("This photo is too large to send to Shopify.");
}

function reserveEditors(count: number) {
  const tabs: Window[] = [];
  for (let index = 0; index < count; index++) {
    try {
      const tab = window.open("about:blank", "_blank");
      if (!tab) break;
      tab.opener = null;
      tabs.push(tab);
      if (tab.document.body) {
        tab.document.title = "Creating Shopify draft";
        tab.document.body.textContent = "Creating your Shopify draft…";
      }
    } catch {
      break;
    }
  }
  return tabs;
}

function openEditor(tab: Window | undefined, productId: string) {
  if (!tab || tab.closed) return false;
  try {
    tab.location.replace(editorUrl(productId));
    return true;
  } catch {
    return false;
  }
}

async function saveDrafts() {
  if (busy) return;
  const pending = items.filter((item) => !item.productId);
  if (!pending.length) return;
  const editors = reserveEditors(pending.length);
  let unopened = 0;
  busy = true;
  render();
  for (const [index, item] of pending.entries()) {
    item.error = undefined;
    show("Creating draft " + (index + 1) + " of " + pending.length + "…");
    try {
      item.draft = await client.draftAction("recover", {
        draftId: item.draft.id,
      });
      if (["pending", "running"].includes(item.draft.operation_state))
        throw new Error(
          "AutoLister is still checking this item. Try again shortly.",
        );
      if (!item.draft.title || !item.draft.description) {
        await client.executeDraftAttempt(
          item.draft,
          {
            operationId: crypto.randomUUID(),
            inputVersion: item.draft.input_version,
          },
          pending.length > 1 ? (index ? "later" : "first") : undefined,
        );
        item.draft = await client.draftAction("detail", {
          draftId: item.draft.id,
        });
      }
      const data = new FormData();
      const { id, title, description } = item.draft;
      data.set("item", JSON.stringify({ id, title, description }));
      for (const [order, photo] of sourcePhotos(item.draft.photos).entries()) {
        const blob = await client.readDraftPhoto(photo.id);
        data.append(
          "photo",
          await shopifyPhoto(blob),
          "item-photo-" + (order + 1) + ".jpg",
        );
      }
      const saved = await shopifyRequest<{ id: string }>(data);
      if (typeof saved.id !== "string" || !/^\d+$/.test(saved.id))
        throw new Error("Shopify did not return a product link.");
      item.productId = saved.id;
      remember();
      if (!openEditor(editors[index], saved.id)) unopened++;
    } catch (error) {
      editors[index]?.close();
      item.error = errorMessage(error, "This draft could not be saved.");
    }
    render();
  }
  const done = pending.filter((item) => item.productId).length;
  const left = pending.length - done;
  show(
    left
      ? done +
          " saved. " +
          left +
          (left === 1 ? " needs attention." : " need attention.")
      : done +
          (done === 1 ? " draft saved." : " drafts saved.") +
          (unopened && pending.length > 1 && editors.length < pending.length
            ? " Some editor tabs did not open automatically."
            : ""),
  );
  busy = false;
  render();
  if (pending.length === 1 && unopened && pending[0].productId)
    window.open("shopify://admin/products/" + pending[0].productId, "_top");
}

async function start() {
  const { shop } = await shopifyRequest<{ shop: string }>();
  shopDomain = shop;
  emailForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = emailForm.querySelector("button")!;
    button.disabled = true;
    try {
      await requestMagicLink(select<HTMLInputElement>("email").value);
      codeForm.hidden = false;
      show("Check your email for the sign-in code.");
      select<HTMLInputElement>("code").focus();
    } catch (error) {
      show(errorMessage(error, "The sign-in code could not be sent."));
    } finally {
      button.disabled = false;
    }
  });
  codeForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = codeForm.querySelector("button")!;
    button.disabled = true;
    try {
      await verifyEmailOtp(
        select<HTMLInputElement>("email").value,
        select<HTMLInputElement>("code").value,
      );
      await openWorkspace(shop);
    } catch (error) {
      show(errorMessage(error, "This sign-in code could not be verified."));
    } finally {
      button.disabled = false;
    }
  });
  reviewerForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = reviewerForm.querySelector("button")!;
    const password = select<HTMLInputElement>("reviewer-password");
    button.disabled = true;
    try {
      await signInReviewer(
        createBrowserSupabaseClient(),
        password.value,
        "shopify-review@autolister.app",
      );
      password.value = "";
      await openWorkspace(shop);
    } catch (error) {
      show(errorMessage(error, "Reviewer sign-in failed."));
    } finally {
      button.disabled = false;
    }
  });
  picker.addEventListener("change", () => {
    const files = Array.from(picker.files || []);
    picker.value = "";
    void addPhotos(files);
  });
  group.addEventListener("click", () => void groupPhotos());
  generate.addEventListener("click", () => void saveDrafts());
  await openWorkspace(shop);
}

void start().catch((error) =>
  show(errorMessage(error, "AutoLister could not open.")),
);
