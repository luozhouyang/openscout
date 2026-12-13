/**
 * Central selector map for Temu pages.
 *
 * Temu ships hashed CSS class names that change frequently, so every field
 * lists candidates in preference order (`string | readonly string[]`). Each
 * lookup tries candidates in order and uses the first selector that matches;
 * callers record a warning when no candidate matches.
 *
 * Extraction only reads the rendered DOM. It never calls Temu's private APIs.
 */
export type Selector = string | readonly string[];

export interface SelectorMap {
  search: {
    resultCards: Selector;
    title: Selector;
    price: Selector;
    rating: Selector;
    reviewCount: Selector;
    image: Selector;
    link: Selector;
    sellerName: Selector;
    sellerId: Selector;
    /** Link to the next search results document, when Temu renders one. */
    nextPage: Selector;
    /** Scrollable results container for infinite-scroll search pages. */
    scrollContainer: Selector;
  };
  product: {
    title: Selector;
    price: Selector;
    rating: Selector;
    reviewCount: Selector;
    images: Selector;
    description: Selector;
    sellerName: Selector;
    sellerId: Selector;
    category: Selector;
    canonical: Selector;
    ogUrl: Selector;
    ogTitle: Selector;
    ogDescription: Selector;
    ogImage: Selector;
    priceAmountMeta: Selector;
    priceCurrencyMeta: Selector;
  };
  reviews: {
    cards: Selector;
    listingId: Selector;
    rating: Selector;
    content: Selector;
    date: Selector;
    country: Selector;
    canonical: Selector;
  };
  block: {
    elements: Selector;
    errorElements: Selector;
  };
}

export const TEMU_SELECTORS = {
  search: {
    // Live search has no semantic card/testid hooks. The stable wrapper is
    // `[data-tooltip^="goodContainer-"]`; the legacy candidates remain for
    // the fixture/older render shape.
    resultCards: [
      '[data-tooltip^="goodContainer-"]',
      '[data-testid="search-result"]',
      '[data-testid="goods-card"]',
      'a[data-goods-id]',
      'a[href*="/goods/"]',
      'a[href*="/product/"]',
      'a[href*="-g-"]',
      '[data-testid*="product-card"]',
      '[class*="goods-card"]',
      '[class*="product-card"]',
      '[class*="search-result"]',
    ],
    title: [
      'h2[aria-label]',
      'h2 span',
      '[data-testid="goods-title"]',
      '[class*="goods-title"]',
      'h3',
      '[class*="title"]',
    ],
    price: [
      '[data-sales] [data-type="price"]',
      '[data-price]',
      '[data-testid="goods-price"]',
      '[class*="goods-price"]',
      '[class*="price-current"]',
      '[class*="sale-price"]',
      '[class*="price-value"]',
      '[class*="price"]',
    ],
    rating: [
      '[data-rating]',
      '[data-testid="goods-rating"]',
      '[data-testid*="rating"]',
      '[class*="goods-rating"]',
      '[class*="rating"]',
      '[role="img"][aria-label*="out of 5"]',
      '[class*="stars"]',
    ],
    reviewCount: ['[data-review-count]', '[class*="review-count"]', '[class*="reviews"]'],
    image: ['img[data-js-main-img]', '[data-tooltip^="goodsImage-"] img', 'img'],
    link: ['a[href*="-g-"]', 'a[href]'],
    sellerName: ['[data-seller-name]', '[class*="seller-name"]', '[class*="seller"]'],
    sellerId: ['[data-seller-id]'],
    nextPage: ['a[rel="next"]', '[data-testid="next-page"]'],
    scrollContainer: ['#main', '[data-testid="search-results"]', 'main'],
  },
  product: {
    title: [
      '[data-testid="product-title"]',
      '[data-testid="product-name"]',
      'h1',
      '[class*="product-title"]',
      '[class*="product-name"]',
      '[class*="title"]',
    ],
    price: [
      '[data-price]',
      '[data-testid="product-price"]',
      '[class*="product-price"]',
      '[class*="price-current"]',
      '[class*="sale-price"]',
      '[class*="price-value"]',
      '[class*="price"]',
    ],
    rating: [
      '[data-rating]',
      '[data-testid="product-rating"]',
      '[data-testid*="rating"]',
      '[class*="goods-rating"]',
      '[class*="product-rating"]',
      '[class*="rating"]',
      '[role="img"][aria-label*="out of 5"]',
      '[class*="stars"]',
    ],
    reviewCount: ['[data-review-count]', '[class*="review-count"]', '[class*="reviews"]'],
    images: [
      '[class*="gallery"] img',
      '[data-testid*="gallery"] img',
      '[class*="carousel"] img',
      '[class*="product-image"] img',
      'img[data-src]',
      'img[src]',
      'img',
    ],
    description: [
      '[data-testid="product-description"]',
      '[class*="product-description"]',
      '[class*="description"]',
    ],
    sellerName: ['[data-seller-name]', '[class*="seller-name"]', 'a[href*="/store/"]'],
    sellerId: ['[data-seller-id]', 'a[href*="/store/"]'],
    category: ['[class*="breadcrumb"]', 'nav[aria-label*="breadcrumb"]'],
    canonical: ['link[rel="canonical"]'],
    ogUrl: ['meta[property="og:url"]'],
    ogTitle: ['meta[property="og:title"]'],
    ogDescription: ['meta[name="description"]', 'meta[property="og:description"]'],
    ogImage: ['meta[property="og:image"]'],
    priceAmountMeta: ['meta[property="product:price:amount"]', 'meta[itemprop="price"]'],
    priceCurrencyMeta: [
      'meta[property="product:price:currency"]',
      'meta[itemprop="priceCurrency"]',
    ],
  },
  reviews: {
    cards: [
      '[data-review-id]',
      '[data-testid="review-card"]',
      '[data-testid="review"]',
      'article[class*="review-card"]',
      '[class*="review-card"]',
      '[class*="review-item"]',
      '[class*="comment-card"]',
      'article[class*="review"]',
      'li[class*="review"]',
    ],
    listingId: ['[data-listing-id]'],
    rating: [
      '[data-rating]',
      '[data-testid*="rating"]',
      '[class*="review-rating"]',
      '[class*="rating"]',
      '[aria-label*="out of 5"]',
      '[role="img"][aria-label*="out of 5"]',
      '[class*="stars"]',
    ],
    content: ['[data-review-content]', '[class*="review-content"]', '[class*="comment"]', 'p'],
    date: ['time[datetime]', '[data-review-date]', 'time', '[class*="date"]'],
    country: ['[data-country]', '[class*="country"]'],
    canonical: ['link[rel="canonical"]'],
  },
  block: {
    elements: [
      '#captcha-container',
      '[data-testid*="captcha"]',
      '[class*="captcha"]',
      '[id*="captcha"]',
      '[class*="robot-check"]',
    ],
    errorElements: [
      '[data-error-code]',
      '[data-status-code="403"]',
      '[data-status-code="429"]',
      '[data-testid*="forbidden"]',
      '[data-testid*="access-denied"]',
      '[class*="access-denied"]',
      '[class*="blocked-page"]',
      '[class*="error-page"]',
      '[class*="interstitial"]',
    ],
  },
} as const satisfies SelectorMap;

function toCandidates(selector: Selector): readonly string[] {
  return typeof selector === 'string' ? [selector] : selector;
}

/** Returns every element matched by the first selector that matches anything. */
export function queryAll(root: ParentNode, selector: Selector): Element[] {
  for (const candidate of toCandidates(selector)) {
    try {
      const matches = root.querySelectorAll(candidate);
      if (matches.length > 0) {
        return [...matches];
      }
    } catch {
      // A malformed candidate must not stop the remaining fallbacks.
    }
  }
  return [];
}

export function queryFirst(root: ParentNode, selector: Selector): Element | undefined {
  for (const candidate of toCandidates(selector)) {
    try {
      const match = root.querySelector(candidate);
      if (match !== null) {
        return match;
      }
    } catch {
      // A malformed candidate must not stop the remaining fallbacks.
    }
  }
  return undefined;
}

export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function elementText(element: Element | undefined): string | undefined {
  if (element === undefined) {
    return undefined;
  }
  const text = collapseWhitespace(element.textContent ?? '');
  return text.length > 0 ? text : undefined;
}

export function readText(root: ParentNode, selector: Selector): string | undefined {
  return elementText(queryFirst(root, selector));
}

export function readAttribute(
  root: ParentNode,
  selector: Selector,
  name: string,
): string | undefined {
  const element = queryFirst(root, selector);
  if (element === undefined) {
    return undefined;
  }
  const value = element.getAttribute(name);
  return value === null || value.trim().length === 0 ? undefined : value.trim();
}

export function readMeta(document: Document, selector: Selector): string | undefined {
  return readAttribute(document, selector, 'content');
}

export function readHref(document: Document, selector: Selector): string | undefined {
  return readAttribute(document, selector, 'href');
}

const ORIGINAL_PRICE_SELECTOR = 'del, s, [class*="original"], [class*="strike"], [class*="market"]';

function isOriginalPrice(element: Element): boolean {
  return element.closest(ORIGINAL_PRICE_SELECTOR) !== null;
}

/**
 * Reads a current price from the first non-struck candidate. Struck/original
 * price descendants are removed before reading text so a card that nests both
 * does not concatenate them into one amount.
 */
export function readPriceText(root: ParentNode, selector: Selector): string | undefined {
  for (const element of queryAll(root, selector)) {
    if (isOriginalPrice(element)) {
      continue;
    }

    const fromAttribute = element.getAttribute('data-price');
    if (fromAttribute !== null && fromAttribute.trim().length > 0) {
      return fromAttribute.trim();
    }

    const clone = element.cloneNode(true) as Element;
    for (const original of clone.querySelectorAll(ORIGINAL_PRICE_SELECTOR)) {
      original.remove();
    }

    const text = elementText(clone);
    if (text !== undefined) {
      return text;
    }
  }
  return undefined;
}

export function resolveUrl(raw: string | undefined, baseUrl: string): string | undefined {
  if (raw === undefined) {
    return undefined;
  }

  const value = raw.trim();
  if (value.length === 0 || value.startsWith('data:') || value.startsWith('blob:')) {
    return undefined;
  }

  try {
    const url = new URL(value, baseUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return undefined;
    }
    url.hash = '';
    return url.toString();
  } catch {
    return undefined;
  }
}

function firstSrcsetCandidate(value: string | null): string | undefined {
  if (value === null) {
    return undefined;
  }
  const first = value.split(',')[0]?.trim();
  if (first === undefined || first.length === 0) {
    return undefined;
  }
  return first.split(/\s+/)[0];
}

function imageSource(element: Element): string | undefined {
  const lazySource = element.getAttribute('data-src');
  if (lazySource !== null && lazySource.trim().length > 0) {
    return lazySource;
  }

  const dataSrcset = element.getAttribute('data-srcset');
  const fromDataSrcset = firstSrcsetCandidate(dataSrcset);
  if (fromDataSrcset !== undefined) {
    return fromDataSrcset;
  }

  const srcset = element.getAttribute('srcset');
  const fromSrcset = firstSrcsetCandidate(srcset);
  if (fromSrcset !== undefined) {
    return fromSrcset;
  }

  const src = element.getAttribute('src');
  return src !== null && src.trim().length > 0 ? src : undefined;
}

/** Collects and de-duplicates absolute http(s) image URLs. */
export function collectImages(root: ParentNode, selector: Selector, baseUrl: string): string[] {
  const images: string[] = [];
  const seen = new Set<string>();

  for (const element of queryAll(root, selector)) {
    const resolved = resolveUrl(imageSource(element), baseUrl);
    if (resolved === undefined || seen.has(resolved)) {
      continue;
    }
    seen.add(resolved);
    images.push(resolved);
  }

  return images;
}
