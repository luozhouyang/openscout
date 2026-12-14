export interface SellerDisplaySource {
  name?: string | undefined;
  shopUrl?: string | undefined;
}

/** name → shop handle → fallback. The internal seller id is never a label. */
export function sellerDisplayName(seller: SellerDisplaySource, fallback: string): string {
  const name = seller.name?.trim();
  if (name !== undefined && name.length > 0) {
    return name;
  }
  const shopUrl = seller.shopUrl?.trim();
  if (shopUrl !== undefined && shopUrl.length > 0) {
    try {
      const url = new URL(shopUrl);
      const segment = url.pathname
        .split('/')
        .filter((part) => part.length > 0)
        .at(-1);
      return decodeURIComponent(segment ?? url.hostname.replace(/^www\./u, ''));
    } catch {
      return shopUrl;
    }
  }
  return fallback;
}
