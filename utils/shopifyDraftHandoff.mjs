import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

const namespace = "autolister_qa";
const key = "source_draft_id";
const imageLimit = 4 * 1024 * 1024;
const productFields = `id status source: metafield(namespace: "${namespace}", key: "${key}") { value }
  media(first: 11) { nodes { id alt status } }`;

const queries = {
  FindDraft: `query FindDraft($handle: String!) {
    productByIdentifier(identifier: {handle: $handle}) { ${productFields} }
  }`,
  StagePhotos: `mutation StagePhotos($input: [StagedUploadInput!]!) {
    stagedUploadsCreate(input: $input) { stagedTargets { url resourceUrl parameters { name value } } userErrors { message } }
  }`,
  SaveDraft: `mutation SaveDraft($identifier: ProductSetIdentifiers!, $input: ProductSetInput!) {
    productSet(identifier: $identifier, input: $input, synchronous: true) { product { ${productFields} } userErrors { message } }
  }`,
  ReorderPhotos: `mutation ReorderPhotos($id: ID!, $moves: [MoveInput!]!) {
    productReorderMedia(id: $id, moves: $moves) { job { id } mediaUserErrors { message } }
  }`,
  StoreLocation: `query StoreLocation { shop { currencyCode } locations(first: 2) { nodes { id isActive } } }`,
};

export class RejectedInput extends Error {}

export async function parseDraftRequest(form) {
  let item;
  try {
    item = JSON.parse(form.get("item"));
  } catch {
    throw new RejectedInput("Choose a draft to send.");
  }
  if (!item || typeof item !== "object")
    throw new RejectedInput("Choose a draft to send.");
  const { id, title, description, sku, price } = item;
  if (
    typeof id !== "string" ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)
  )
    throw new RejectedInput("Choose a saved draft to send.");
  if (
    typeof title !== "string" ||
    !title.trim() ||
    title.length > 200 ||
    typeof description !== "string" ||
    !description.trim() ||
    description.length > 10000
  )
    throw new RejectedInput("Add a title and description before sending.");
  if (
    sku !== undefined &&
    (typeof sku !== "string" ||
      !sku.trim() ||
      sku.length > 64 ||
      /[\x00-\x1f]/.test(sku))
  )
    throw new RejectedInput("Enter a SKU of up to 64 characters.");
  if (
    price !== undefined &&
    (typeof price !== "string" ||
      !/^\d{1,7}(?:\.\d{1,2})?$/.test(price) ||
      Number(price) <= 0)
  )
    throw new RejectedInput(
      "Enter a price greater than zero with up to two decimals.",
    );
  const photos = form.getAll("photo");
  if (!photos.length || photos.length > 10)
    throw new RejectedInput("Choose one to ten photos per draft.");
  for (const photo of photos) {
    if (
      !(photo instanceof Blob) ||
      photo.type !== "image/jpeg" ||
      photo.size < 4 ||
      photo.size > imageLimit
    )
      throw new RejectedInput("Each photo must be a JPEG of 4 MB or less.");
    const bytes = new Uint8Array(await photo.slice(0, 3).arrayBuffer());
    if (bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255)
      throw new RejectedInput("A photo is not a valid JPEG.");
  }
  return {
    id,
    title: title.trim(),
    description,
    sku: sku?.trim(),
    price: price === undefined ? undefined : Number(price).toFixed(2),
    photos,
  };
}

function descriptionHtml(text) {
  const escape = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return `<p>${text.replace(/[&<>"']/g, (match) => escape[match]).replace(/\r?\n/g, "<br>")}</p>`;
}

function checkErrors(result) {
  if (!result)
    throw new Error("Shopify returned an empty response. Try again.");
  const errors = result.userErrors ?? result.mediaUserErrors;
  if (errors?.length) throw new Error(errors[0].message);
  return result;
}

export function createDraftHandoff({
  transport,
  locationId,
  upload,
  pause = sleep,
}) {
  const pending = new Map();
  async function send(item) {
    const hash = createHash("sha256").update(item.id).digest("hex");
    const handle = `autolister-qa-${hash}`;
    const labels = item.photos.map(
      (_, i) => `${item.title} (photo ${i + 1} of ${item.photos.length})`,
    );
    const find = async () =>
      (await transport("FindDraft", { handle })).productByIdentifier;
    let product = await find();
    if (!product) {
      const location =
        typeof locationId === "function" ? await locationId() : locationId;
      const filenames = item.photos.map(
        (_, i) => `autolister-${hash}-${i + 1}.jpg`,
      );
      const { stagedTargets } = checkErrors(
        (
          await transport("StagePhotos", {
            input: filenames.map((filename, i) => ({
              filename,
              resource: "IMAGE",
              mimeType: "image/jpeg",
              httpMethod: "POST",
              fileSize: String(item.photos[i].size),
            })),
          })
        ).stagedUploadsCreate,
      );
      if (stagedTargets?.length !== filenames.length)
        throw new Error("Shopify could not prepare every photo. Try again.");
      for (const [index, target] of stagedTargets.entries())
        await upload(target, item.photos[index], filenames[index]);
      const response = await transport("SaveDraft", {
        identifier: { handle },
        input: {
          handle,
          status: "DRAFT",
          title: item.title,
          descriptionHtml: descriptionHtml(item.description),
          productOptions: [
            { name: "Title", values: [{ name: "Default Title" }] },
          ],
          variants: [
            {
              optionValues: [{ optionName: "Title", name: "Default Title" }],
              inventoryItem: { tracked: Boolean(location), sku: item.sku },
              inventoryPolicy: "DENY",
              ...(location
                ? {
                    inventoryQuantities: [
                      { locationId: location, name: "available", quantity: 1 },
                    ],
                  }
                : {}),
              price: item.price,
            },
          ],
          metafields: [
            { namespace, key, type: "single_line_text_field", value: item.id },
          ],
          files: stagedTargets.map((target, i) => ({
            originalSource: target.resourceUrl,
            contentType: "IMAGE",
            alt: labels[i],
            filename: filenames[i],
          })),
        },
      });
      product = checkErrors(response.productSet).product;
    }
    let reordered = false;
    for (let attempt = 0; attempt < 8; attempt++) {
      if (!product)
        throw new Error("Shopify could not find the saved draft. Try again.");
      if (product.source?.value !== item.id)
        throw new Error("A different product already uses this handle.");
      if (product.status !== "DRAFT")
        throw new Error(
          "This product is no longer a draft. Open it in Shopify to manage it.",
        );
      const media = product.media.nodes;
      if (media.some((photo) => photo.status === "FAILED"))
        throw new Error(
          "A Shopify photo failed to process. Open the draft in Shopify to replace it.",
        );
      if (
        media.length === labels.length &&
        media.every((photo) => photo.status === "READY")
      ) {
        if (media.every((photo, i) => photo.alt === labels[i]))
          return { id: product.id, mediaCount: media.length };
        const ordered = labels.map((label) =>
          media.find((photo) => photo.alt === label),
        );
        if (ordered.some((photo) => !photo))
          throw new Error(
            "This Shopify draft has different photos. Edit it in Shopify.",
          );
        if (!reordered) {
          const current = media.map((photo) => photo.id);
          const moves = [];
          for (const [index, photo] of ordered.entries()) {
            const from = current.indexOf(photo.id);
            if (from === index) continue;
            current.splice(index, 0, ...current.splice(from, 1));
            moves.push({ id: photo.id, newPosition: String(index) });
          }
          checkErrors(
            (await transport("ReorderPhotos", { id: product.id, moves }))
              .productReorderMedia,
          );
          reordered = true;
        }
      }
      await pause(900);
      product = await find();
    }
    throw new Error(
      "Shopify is still processing the photos. Try again to check the same draft.",
    );
  }

  return function handoff(item) {
    if (pending.has(item.id)) return pending.get(item.id);
    const transfer = send(item).finally(() => pending.delete(item.id));
    pending.set(item.id, transfer);
    return transfer;
  };
}

export function createShopifyHandoffForShop(shop, getToken, stockOne = false) {
  if (
    typeof shop !== "string" ||
    !/^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/.test(shop)
  )
    throw new Error("Invalid Shopify store.");
  async function transport(operation, variables) {
    const response = await fetch(
      "https://" + shop + "/admin/api/2026-10/graphql.json",
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(18000),
        headers: {
          "Content-Type": "application/json",
          "X-Shopify-Access-Token": await getToken(),
        },
        body: JSON.stringify({ query: queries[operation], variables }),
      },
    );
    if (!response.ok)
      throw new Error(`Shopify returned ${response.status}. Try again.`);
    const payload = await response.json();
    if (payload.errors?.length) throw new Error(payload.errors[0].message);
    if (!payload.data)
      throw new Error("Shopify returned an empty response. Try again.");
    return payload.data;
  }

  return createDraftHandoff({
    transport,
    locationId: stockOne
      ? async () => {
          const { shop: details, locations } = await transport("StoreLocation");
          const active = locations.nodes.filter(
            (location) => location.isActive,
          );
          if (details.currencyCode !== "EUR" || active.length !== 1)
            throw new Error(
              "The test store must use EUR with one active inventory location.",
            );
          return active[0].id;
        }
      : undefined,
    upload: async (target, photo, filename) => {
      if (new URL(target.url).protocol !== "https:")
        throw new Error("Shopify returned an invalid upload target.");
      const body = new FormData();
      for (const { name, value } of target.parameters) body.append(name, value);
      body.append("file", photo, filename);
      const response = await fetch(target.url, {
        method: "POST",
        body,
        redirect: "error",
        signal: AbortSignal.timeout(25000),
      });
      if (!response.ok)
        throw new Error("A Shopify photo could not be uploaded. Try again.");
    },
  });
}
