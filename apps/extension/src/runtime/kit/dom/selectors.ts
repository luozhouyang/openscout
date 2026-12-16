/**
 * Selector contracts shared by marketplace adapters.
 *
 * A selector map describes *where* a value lives; the adapters own how the raw
 * value is turned into a normalized field. Every optional selector may be
 * absent from a captured page; an adapter must then omit the field and add a
 * warning rather than substituting a zero or empty placeholder.
 */
export interface FieldSelector {
  /** CSS selector, resolved against the page or result-card root. */
  selector: string;
  /** Attribute to read instead of `textContent`. */
  attribute?: string;
  /** Hint for the generic field reader. */
  transform?: 'text' | 'number' | 'url';
}

export interface SelectorMap {
  searchResult: {
    item: string;
    title: FieldSelector;
    price: FieldSelector;
    url: FieldSelector;
    image: FieldSelector;
    shop: FieldSelector;
    shopUrl?: FieldSelector;
    rating?: FieldSelector;
    reviewCount?: FieldSelector;
    /** Link to the next search results document, when the platform paginates. */
    nextPage?: FieldSelector;
    /** Scrollable results container for infinite-scroll search pages. */
    scrollContainer?: FieldSelector;
  };
  listing: {
    title: FieldSelector;
    price: FieldSelector;
    description: FieldSelector;
    images: FieldSelector;
    seller: FieldSelector;
    rating?: FieldSelector;
    reviewCount?: FieldSelector;
    category?: FieldSelector;
  };
  shop: {
    name: FieldSelector;
    country?: FieldSelector;
    listingCount?: FieldSelector;
    rating?: FieldSelector;
  };
  reviews: {
    item: string;
    rating: FieldSelector;
    content: FieldSelector;
    author?: FieldSelector;
    date?: FieldSelector;
  };
}
