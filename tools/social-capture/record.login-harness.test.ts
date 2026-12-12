// @vitest-environment node
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { chromium } from 'playwright';
import { afterEach, describe, expect, it } from 'vitest';

import { recordCapture } from './record.ts';

/**
 * Local-only login harness: a throwaway HTTP server serves the same /search URL
 * as a login wall first and the target page second. The target page fires an
 * early JSON request; because capture attaches after login but before the second
 * navigation, that response must be recorded while the login-page request is not.
 *
 * This is the browser integration path. It is skipped when Playwright's Chromium
 * is not installed, leaving the no-browser unit tests in record.test.ts.
 */

const chromiumAvailable = existsSync(chromium.executablePath());
const tempDirectories: string[] = [];
const servers: Server[] = [];

const LOGIN_HTML = [
  '<!doctype html><html><body>',
  '<h1>Sign in</h1>',
  '<div id="logged-in" style="display:none">Logged in</div>',
  "<script>fetch('/login-auth.json').then(() => { document.getElementById('logged-in').style.display = 'block'; });</script>",
  '</body></html>',
].join('');

const TARGET_HTML = [
  '<!doctype html><html><body>',
  '<h1>Target search</h1>',
  "<script>fetch('/early.json');</script>",
  '</body></html>',
].join('');

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
  });
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(closeServer));
  await Promise.all(
    tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('login capture ordering harness', () => {
  it.skipIf(!chromiumAvailable)(
    'captures early target JSON after login and not the login-pass response',
    async () => {
      let searchRequests = 0;
      const server = createServer((request, response) => {
        const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;

        if (path === '/search') {
          searchRequests += 1;
          response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          response.end(searchRequests === 1 ? LOGIN_HTML : TARGET_HTML);
          return;
        }

        if (path === '/login-auth.json' || path === '/early.json') {
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          response.end(JSON.stringify({ endpoint: path }));
          return;
        }

        response.writeHead(404, { 'content-type': 'text/plain' });
        response.end('not found');
      });

      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve());
      });
      servers.push(server);

      const { port } = server.address() as AddressInfo;
      const directory = await mkdtemp(join(tmpdir(), 'social-capture-login-'));
      tempDirectories.push(directory);

      const result = await recordCapture({
        platform: 'x',
        url: `http://127.0.0.1:${port}/search`,
        outDir: join(directory, 'out'),
        profileDir: join(directory, 'profile'),
        headed: false,
        loginSelector: '#logged-in',
        loginTimeoutMs: 15_000,
        waitMs: 750,
        allowlist: [/\/(?:early|login-auth)\.json$/],
      });

      expect(searchRequests).toBe(2);
      expect(result.responses.length).toBeGreaterThanOrEqual(1);
      expect(result.responses.some((entry) => entry.url.endsWith('/early.json'))).toBe(true);
      expect(result.responses.some((entry) => entry.url.endsWith('/login-auth.json'))).toBe(false);
    },
    30_000,
  );
});
