export class RejectedInput extends Error {}
export function parseDraftRequest(form: FormData): Promise<{
  id: string;
  title: string;
  description: string;
  sku?: string;
  price?: string;
  photos: Blob[];
}>;
export function createShopifyHandoffForShop(
  shop: string,
  getToken: () => Promise<string>,
  stockOne?: boolean,
): (
  draft: Awaited<ReturnType<typeof parseDraftRequest>>,
) => Promise<{ id: string; mediaCount: number }>;
