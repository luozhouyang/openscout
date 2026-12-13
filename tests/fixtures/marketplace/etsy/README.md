# Etsy fixtures

Most files here are small, hand-shaped documents for selector drift and block
states. `captured-listing-4365102303.html` is different: it is a sanitized DOM
capture of a real Etsy listing.

- Source:
  `https://www.etsy.com/sg-en/listing/4365102303/handmade-ceramic-sponge-holder-soap-dish`
- Captured: 2026-12-13 from a live Chrome render.
- Removed before committing: scripts, styles, iframes, stylesheet links,
  `srcset` attributes, Etsy account ids and the CSRF nonce.
- Kept: the listing markup that the adapter reads, including the main
  carousel, the thumbnail strip and the video thumbnail. Those extra images
  are the regression this capture guards: a bare carousel selector collected
  23 images while the quick-add contract accepts 20.

It is used by `pages.test.ts` (selector extraction) and
`tests/e2e/quick-add-real-listing.spec.ts` (real Chromium content script plus
the quick-add service).

`captured-shop-BZceramics.html` is the matching real shop-page capture:

- Source: `https://www.etsy.com/sg-en/shop/BZceramics`
- Captured: 2026-12-13 from the same live Chrome session.
- Kept: the JSON-LD `Organization` block and the visible shop stats
  (sales highlight, years on Etsy, rating, review count, admirers).
- Sanitized the same way as the listing capture; non-JSON-LD scripts are
  removed.
