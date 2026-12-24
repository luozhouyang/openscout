/**
 * Embedded page JSON snapshots for social detail pages.
 *
 * Some platforms render detail data into a server-side JSON blob instead of
 * issuing a network response (TikTok's `__UNIVERSAL_DATA_FOR_REHYDRATION__`,
 * Pinterest's `__PWS_INITIAL_PROPS__`). The MAIN-world entrypoint can read
 * those globals and forwards a bounded, platform-scoped body to the isolated
 * world. Only known globals and the focal object are read; nothing else on the
 * page is enumerated.
 *
 * A snapshot is still untrusted: the bridge validates the message envelope and
 * the adapter validates every field it maps.
 */

export const SOCIAL_SNAPSHOT_REQUEST_CHANNEL = 'product-scout.social.snapshot.v1';
export const SOCIAL_SNAPSHOT_REQUEST_ACTION = 'capture';

export interface EmbeddedSnapshot {
  /** Platform whose page global supplied the body. */
  platform: 'tiktok' | 'pinterest' | 'youtube';
  /** Structural JSON body the adapter understands. */
  body: unknown;
}

type PageScope = Window & typeof globalThis;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readRecord(value: unknown, key: string): Record<string, unknown> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const child = value[key];
  return isRecord(child) ? child : undefined;
}

function isHost(url: URL, domain: string): boolean {
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * Reads the focal TikTok video detail object. `webapp.video-detail` carries
 * `itemInfo.itemStruct`; a non-detail page has no such scope and returns
 * undefined.
 */
function readTiktokSnapshot(scope: PageScope): unknown {
  try {
    const universal = (scope as unknown as Record<string, unknown>)[
      '__UNIVERSAL_DATA_FOR_REHYDRATION__'
    ];
    const defaultScope = readRecord(universal, '__DEFAULT_SCOPE__');
    return defaultScope?.['webapp.video-detail'];
  } catch {
    return undefined;
  }
}

/**
 * Reads only the pin named by `/pin/<id>/` from Pinterest's initial Redux
 * state. The adapter accepts either the pin object or `{ pins: [...] }`.
 */
function readPinterestSnapshot(scope: PageScope, pageUrl: URL): unknown {
  try {
    const initial = (scope as unknown as Record<string, unknown>)['__PWS_INITIAL_PROPS__'];
    const redux = readRecord(initial, 'initialReduxState');
    const pins = readRecord(redux, 'pins');
    if (pins === undefined) {
      return undefined;
    }

    const match = /^\/pin\/([^/]+)\/?/.exec(pageUrl.pathname);
    const focalId = match?.[1];
    // Never guess a focal pin: the Redux state can contain only related pins
    // before hydration, and capturing one would attach comments to another pin.
    if (focalId === undefined || !isRecord(pins[focalId])) {
      return undefined;
    }

    return { pins: [pins[focalId]] };
  } catch {
    return undefined;
  }
}

/**
 * Reads YouTube's initial search data or player response depending on the
 * current page. Search pages now render `ytInitialData` into the document
 * instead of issuing a `/youtubei/v1/search` request; watch/shorts pages keep
 * the embedded player response.
 */
function readYoutubeSnapshot(scope: PageScope, pageUrl: URL): unknown {
  try {
    const pathname = pageUrl.pathname;
    const globals = scope as unknown as Record<string, unknown>;
    if (pathname === '/results' || pathname === '/results/') {
      const initial = globals['ytInitialData'];
      return isRecord(initial) ? initial : undefined;
    }
    if (pathname === '/watch' || pathname === '/watch/' || pathname.startsWith('/shorts/')) {
      const player = globals['ytInitialPlayerResponse'];
      return isRecord(player) ? player : undefined;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads the platform's known embedded detail JSON for the current page.
 * Returns undefined on any other host, on a non-detail page or when the page
 * global is absent. Never throws.
 */
export function readEmbeddedSnapshot(scope: PageScope, pageUrl: URL): EmbeddedSnapshot | undefined {
  const body = isHost(pageUrl, 'tiktok.com')
    ? readTiktokSnapshot(scope)
    : isHost(pageUrl, 'pinterest.com')
      ? readPinterestSnapshot(scope, pageUrl)
      : isHost(pageUrl, 'youtube.com')
        ? readYoutubeSnapshot(scope, pageUrl)
        : undefined;

  if (body === undefined) {
    return undefined;
  }
  if (isHost(pageUrl, 'tiktok.com')) {
    return { platform: 'tiktok', body };
  }
  if (isHost(pageUrl, 'pinterest.com')) {
    return { platform: 'pinterest', body };
  }
  return { platform: 'youtube', body };
}
