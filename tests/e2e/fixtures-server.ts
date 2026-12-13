import { createServer, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { BrowserContext, Route } from '@playwright/test';

/**
 * Static fixture server for the marketplace HTML captured under
 * `tests/fixtures/marketplace`.
 *
 * The Playwright collection spec routes `www.etsy.com` / `www.temu.com`
 * requests to this local origin, so the extension never reaches the real
 * marketplaces. Amazon review URLs are routed to the sanitized reviews capture
 * even though the full Amazon chain is not enabled yet. Every response is
 * injected with `data-fixture-version` when the captured page does not already
 * declare it, which lets the E2E assert it read the fixture rather than a live
 * page.
 */

export const FIXTURE_ROOT = fileURLToPath(new URL('../fixtures/marketplace/', import.meta.url));

const MANIFEST_PATH = join(FIXTURE_ROOT, 'manifest.json');

export type FixturePlatform = 'etsy' | 'temu' | 'amazon';

export interface FixtureManifest {
  version: string;
  platforms: Record<FixturePlatform, { origin: string; pages: Record<string, string> }>;
}

export interface FixturePage {
  platform: FixturePlatform;
  name: string;
  file: string;
  path: string;
  url: string;
  html: string;
}

export interface FixtureServer {
  /** Local origin, e.g. `http://127.0.0.1:54321`. */
  readonly url: string;
  /** Explicit origin alias for routing assertions. */
  readonly origin: string;
  readonly version: string;
  /** Read a fixture and inject the version marker. */
  page(platform: FixturePlatform, name: string): Promise<FixturePage>;
  /** Absolute local URL for a fixture page. */
  pageUrl(platform: FixturePlatform, name: string): string;
  close(): Promise<void>;
  stop(): Promise<void>;
}

export function loadFixtureManifest(path = MANIFEST_PATH): FixtureManifest {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof (parsed as { version?: unknown }).version !== 'string'
  ) {
    throw new Error(`Invalid marketplace fixture manifest: ${path}`);
  }

  const manifest = parsed as FixtureManifest;
  for (const platform of ['etsy', 'temu', 'amazon'] as const) {
    const entry = manifest.platforms?.[platform];
    if (entry === undefined || typeof entry.origin !== 'string') {
      throw new Error(`Fixture manifest is missing platform "${platform}": ${path}`);
    }
  }
  return manifest;
}

/** Adds `data-fixture-version` to the root element unless the fixture has one. */
export function injectFixtureVersion(html: string, version: string): string {
  const rootTag = /<html\b([^>]*)>/i.exec(html);
  if (rootTag === null) {
    return html;
  }
  if (/\bdata-fixture-version\s*=/i.test(rootTag[1] ?? '')) {
    return html;
  }

  const [tag, attributes = ''] = rootTag;
  return html.replace(tag, `<html${attributes} data-fixture-version="${version}">`);
}

function fixturePath(manifest: FixtureManifest, platform: FixturePlatform, name: string): string {
  const file = manifest.platforms[platform].pages[name];
  if (file === undefined) {
    throw new Error(`No fixture page "${name}" for platform "${platform}"`);
  }
  // The manifest is trusted, but keep path traversal impossible if it is
  // edited by hand later.
  if (basename(file) !== file || !/\.html$/i.test(file)) {
    throw new Error(`Invalid fixture file name: ${file}`);
  }
  return join(FIXTURE_ROOT, platform, file);
}

function contentType(file: string): string {
  return file.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream';
}

function writeHtmlResponse(
  response: import('node:http').ServerResponse,
  status: number,
  body: string,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  response.end(body);
}

async function handleRequest(
  request: import('node:http').IncomingMessage,
  response: import('node:http').ServerResponse,
  manifest: FixtureManifest,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    writeHtmlResponse(response, 405, 'Method Not Allowed');
    return;
  }

  const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
  if (requestUrl.pathname === '/manifest.json') {
    response.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(JSON.stringify(manifest));
    return;
  }

  const match = /^\/fixtures\/(etsy|temu|amazon)\/([a-z0-9-]+\.html)$/i.exec(requestUrl.pathname);
  if (match === null) {
    writeHtmlResponse(response, 404, 'Not Found');
    return;
  }

  const [, platformValue, file] = match;
  if (platformValue === undefined || file === undefined) {
    writeHtmlResponse(response, 404, 'Not Found');
    return;
  }
  const platform = platformValue.toLowerCase() as FixturePlatform;

  // Only manifest-declared pages are exposed. This keeps the server static and
  // prevents an arbitrary file read even if the fixture directory gains files.
  const files = Object.values(manifest.platforms[platform].pages);
  if (!files.includes(file)) {
    writeHtmlResponse(response, 404, 'Not Found');
    return;
  }

  const html = injectFixtureVersion(
    await readFile(join(FIXTURE_ROOT, platform, file), 'utf8'),
    manifest.version,
  );

  if (request.method === 'HEAD') {
    response.writeHead(200, {
      'content-type': contentType(file),
      'cache-control': 'no-store',
      'x-fixture-version': manifest.version,
    });
    response.end();
    return;
  }

  writeHtmlResponse(response, 200, html, { 'x-fixture-version': manifest.version });
}

export interface FixtureRoute {
  platform: FixturePlatform;
  name: string;
}

/** Resolves one marketplace URL to the captured page that should serve it. */
export type FixtureRouteResolver = (url: URL) => FixtureRoute | undefined;

/**
 * Maps a marketplace URL to a captured fixture.
 *
 * Unknown URLs return `undefined` so the Playwright router can abort them.
 * Falling back to the network here would make a missing route look like a live
 * collection success and leak real traffic from an otherwise offline spec.
 */
export function resolveMarketplaceFixtureRoute(url: URL): FixtureRoute | undefined {
  const host = url.hostname.toLowerCase();
  const path = url.pathname.toLowerCase();

  if (host === 'www.etsy.com' || host === 'etsy.com') {
    if (path.includes('/reviews')) {
      return { platform: 'etsy', name: 'reviews' };
    }
    if (path.includes('/listing/')) {
      return { platform: 'etsy', name: 'listing' };
    }
    if (path.includes('/shop/') || path.includes('/people/')) {
      return { platform: 'etsy', name: 'seller' };
    }
    // Dedicated page for the user-assisted capture E2E: the spec mutates this
    // fixture in place, so it must not share the captured search page.
    if (path === '/search/session-dedupe') {
      return { platform: 'etsy', name: 'sessionSearch' };
    }
    if (path === '/search' || path.startsWith('/search/')) {
      return { platform: 'etsy', name: 'search' };
    }
    // Etsy also renders listing grids on curated pages; the fixture mirrors a
    // grid whose container is not the search-results wrapper.
    if (path.includes('/r/curated/')) {
      return { platform: 'etsy', name: 'search' };
    }
  }

  if (host === 'www.amazon.com' || host === 'amazon.com') {
    // Dedicated review pages render the same `#cm_cr-review_list` DOM for
    // `/product-reviews/<ASIN>` and `/gp/customer-reviews/<ASIN>`.
    if (path.includes('/product-reviews') || path.includes('/customer-reviews')) {
      return { platform: 'amazon', name: 'reviews' };
    }
    // Seller storefronts use /sp?seller=..., /seller/<id> and /stores/<name>.
    if (/^\/(?:sp|stores|seller)(?:\/|$)/u.test(path)) {
      return { platform: 'amazon', name: 'seller' };
    }
  }

  if (host === 'www.temu.com' || host === 'temu.com') {
    if (path.includes('/reviews')) {
      return { platform: 'temu', name: 'reviews' };
    }
    if (
      path.includes('/goods/') ||
      path.includes('/product/') ||
      url.searchParams.has('goods_id') ||
      url.searchParams.has('goodsId')
    ) {
      return { platform: 'temu', name: 'listing' };
    }
    if (
      path.startsWith('/store/') ||
      path.startsWith('/shop/') ||
      path.startsWith('/mall/') ||
      (path === '/mall.html' && url.searchParams.has('mall_id')) ||
      /-m-[^/]+\.html$/u.test(path)
    ) {
      return { platform: 'temu', name: 'seller' };
    }
    if (
      path.includes('search_result') ||
      path === '/search' ||
      path.startsWith('/search/') ||
      url.searchParams.has('search_key')
    ) {
      return { platform: 'temu', name: 'search' };
    }
  }

  return undefined;
}

/**
 * Fulfills one intercepted request from the fixture server.
 *
 * The resolver is injectable so a spec can serve a failure page (captcha,
 * forbidden) for one otherwise-valid URL without adding test-only handling to
 * the marketplace page router.
 */
export async function routeMarketplaceRequest(
  route: Route,
  context: BrowserContext,
  fixtures: FixtureServer,
  resolve: FixtureRouteResolver = resolveMarketplaceFixtureRoute,
): Promise<void> {
  const requestUrl = new URL(route.request().url());

  // Loopback requests are the fixture server itself and the desktop channel
  // health probe; they must never be aborted by the marketplace router.
  if (
    requestUrl.origin === fixtures.origin ||
    requestUrl.hostname === '127.0.0.1' ||
    requestUrl.hostname === 'localhost'
  ) {
    await route.continue();
    return;
  }

  const fixture = resolve(requestUrl);
  if (fixture === undefined) {
    await route.abort('blockedbyclient');
    return;
  }

  const response = await context.request.get(fixtures.pageUrl(fixture.platform, fixture.name));
  if (requestUrl.pathname.includes('/r/curated/')) {
    // Keep the cards but drop the search-results marker so the page is a true
    // "unknown page type with listing links" case.
    const html = (await response.text()).replace(/data-search-results=""/gu, '');
    await route.fulfill({ status: response.status(), contentType: 'text/html', body: html });
    return;
  }
  await route.fulfill({ response });
}

/** Start the fixture server on an ephemeral loopback port. */
export async function startFixtureServer(
  manifest: FixtureManifest = loadFixtureManifest(),
): Promise<FixtureServer> {
  const server: Server = createServer((request, response) => {
    void handleRequest(request, response, manifest).catch(() => {
      if (!response.headersSent) {
        writeHtmlResponse(response, 500, 'Fixture server error');
      } else {
        response.destroy();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  if (address === null || typeof address === 'string') {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error('Fixture server did not bind a TCP port');
  }

  const origin = `http://127.0.0.1:${(address as AddressInfo).port}`;
  const close = async (): Promise<void> => {
    if (!server.listening) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error === undefined ? resolve() : reject(error)));
    });
  };

  return {
    url: origin,
    origin,
    version: manifest.version,
    async page(platform, name) {
      const path = fixturePath(manifest, platform, name);
      const html = injectFixtureVersion(await readFile(path, 'utf8'), manifest.version);
      return {
        platform,
        name,
        file: basename(path),
        path,
        url: `${origin}/fixtures/${platform}/${basename(path)}`,
        html,
      };
    },
    pageUrl(platform, name) {
      return `${origin}/fixtures/${platform}/${basename(fixturePath(manifest, platform, name))}`;
    },
    close,
    stop: close,
  };
}
/** One fixture page served by the local TLS origin. */
export interface FixtureHttpsRequest {
  url: string;
  host: string;
  path: string;
  platform: FixturePlatform;
  name: string;
  servedAt: string;
}

/** A TLS fixture origin used with Chromium's host resolver mapping. */
export interface FixtureHttpsServer {
  readonly port: number;
  /** Served pages, used as runtime proof that fixture mode never went online. */
  requests(): readonly FixtureHttpsRequest[];
  close(): Promise<void>;
}

export interface FixtureHttpsServerOptions {
  cert: string | Buffer;
  key: string | Buffer;
  manifest?: FixtureManifest;
  /** Injectable so a spec can override one URL with a failure fixture. */
  resolve?: FixtureRouteResolver;
}

async function handleHttpsFixtureRequest(
  request: import('node:http').IncomingMessage,
  response: import('node:http').ServerResponse,
  manifest: FixtureManifest,
  resolve: FixtureRouteResolver,
  record: (entry: FixtureHttpsRequest) => void,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    writeHtmlResponse(response, 405, 'Method Not Allowed');
    return;
  }

  const host = (request.headers.host ?? '').split(':')[0]?.toLowerCase() ?? '';
  if (host.length === 0) {
    writeHtmlResponse(response, 400, 'Missing Host header');
    return;
  }

  const requestUrl = new URL(request.url ?? '/', `https://${host}`);
  const fixture = resolve(requestUrl);
  if (fixture === undefined) {
    writeHtmlResponse(response, 404, 'No fixture route for this marketplace URL');
    return;
  }

  record({
    url: requestUrl.href,
    host,
    path: requestUrl.pathname,
    platform: fixture.platform,
    name: fixture.name,
    servedAt: new Date().toISOString(),
  });

  const path = fixturePath(manifest, fixture.platform, fixture.name);
  const html = injectFixtureVersion(await readFile(path, 'utf8'), manifest.version);
  if (request.method === 'HEAD') {
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-fixture-version': manifest.version,
    });
    response.end();
    return;
  }

  writeHtmlResponse(response, 200, html, { 'x-fixture-version': manifest.version });
}

/**
 * Serves fixtures over HTTPS at the real marketplace hostnames.
 *
 * Playwright request interception does not see the initial navigation of a tab
 * created by `chrome.tabs.create` (an upstream Chromium limitation). The harness
 * therefore launches Chromium with `--host-resolver-rules` that maps
 * `www.etsy.com` / `www.temu.com` to this local TLS origin and ignores its
 * self-signed certificate. URLs, origins and content-script matches stay
 * exactly as they are on the live sites while every response still comes from
 * the captured fixture files.
 */
export async function startFixtureHttpsServer(
  options: FixtureHttpsServerOptions,
): Promise<FixtureHttpsServer> {
  const manifest = options.manifest ?? loadFixtureManifest();
  const resolve = options.resolve ?? resolveMarketplaceFixtureRoute;
  const served: FixtureHttpsRequest[] = [];
  const record = (entry: FixtureHttpsRequest): void => {
    served.push(entry);
    if (served.length > 500) {
      served.shift();
    }
  };
  const server = createHttpsServer(
    { cert: options.cert, key: options.key },
    (request, response) => {
      void handleHttpsFixtureRequest(request, response, manifest, resolve, record).catch(() => {
        if (!response.headersSent) {
          writeHtmlResponse(response, 500, 'Fixture HTTPS server error');
        } else {
          response.destroy();
        }
      });
    },
  );

  await new Promise<void>((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolvePromise();
    });
  });

  const address = server.address();
  if (address === null || typeof address === 'string') {
    await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    throw new Error('Fixture HTTPS server did not bind a TCP port');
  }

  return {
    port: (address as AddressInfo).port,
    requests() {
      return [...served];
    },
    async close() {
      if (!server.listening) {
        return;
      }
      await new Promise<void>((resolvePromise, reject) => {
        server.close((error) => (error === undefined ? resolvePromise() : reject(error)));
      });
    },
  };
}
