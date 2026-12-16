/**
 * Lifecycle predicates for MAIN-world observation.
 *
 * `pagehide` also fires when the document enters the back/forward cache. The
 * same realm is restored by `pageshow`, so tearing the hook down on a persisted
 * `pagehide` would silently stop capture for the rest of the page's life.
 */

/** Whether a `pagehide` event should dispose the hook and control listener. */
export function shouldDisposeOnPageHide(event: { persisted?: boolean }): boolean {
  return event.persisted !== true;
}

/** Whether a `pageshow` event restored a back/forward-cached document. */
export function resumedFromPageCache(event: { persisted?: boolean }): boolean {
  return event.persisted === true;
}
