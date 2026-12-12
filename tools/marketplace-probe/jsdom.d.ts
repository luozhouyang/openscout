/**
 * Minimal local typings for jsdom. The repository depends on `jsdom` but does
 * not install `@types/jsdom`; the live probe only constructs a document.
 */
declare module 'jsdom' {
  export interface JSDOMOptions {
    url?: string;
    contentType?: string;
  }

  export class JSDOM {
    constructor(html?: string, options?: JSDOMOptions);
    readonly window: { document: Document };
  }
}
