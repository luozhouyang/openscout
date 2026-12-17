import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import {
  isAllowedHost,
  isAllowedOrigin,
  startDaemonServer,
  type DaemonServer,
} from '../src/server.ts';

const EXTENSION_ID = 'a'.repeat(32);

function waitForOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
}

function waitForMessage(ws: WebSocket, timeoutMs = 3_000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('timed out waiting for ws message')),
      timeoutMs,
    );
    ws.once('message', (data) => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(data.toString()) as Record<string, unknown>);
      } catch (error) {
        reject(error);
      }
    });
  });
}

function waitForRejectedUpgrade(url: string, headers?: Record<string, string>): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, headers === undefined ? undefined : { headers });
    ws.once('open', () => {
      ws.terminate();
      reject(new Error('expected upgrade to be rejected'));
    });
    ws.once('error', () => resolve());
    ws.once('unexpected-response', () => resolve());
  });
}

describe('startDaemonServer', () => {
  let server: DaemonServer;
  let dataDir: string;
  let webDir: string;
  let cookie: string;

  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'openscout-server-'));
    webDir = await mkdtemp(join(tmpdir(), 'openscout-web-'));
    await writeFile(
      join(webDir, 'index.html'),
      '<!doctype html><html><body>OpenScout UI</body></html>',
    );
    await mkdir(join(webDir, 'assets'), { recursive: true });
    await writeFile(join(webDir, 'assets', 'app.js'), 'console.log("ok");');

    server = await startDaemonServer({
      port: 0,
      dataDir,
      webDir,
      logger: pino({ level: 'silent' }),
    });

    const auth = await fetch(server.authUrl, { redirect: 'manual' });
    expect(auth.status).toBe(302);
    const setCookie = auth.headers.get('set-cookie');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    cookie = (setCookie ?? '').split(';')[0] ?? '';
  });

  afterAll(async () => {
    await server.stop();
    await rm(dataDir, { recursive: true, force: true });
    await rm(webDir, { recursive: true, force: true });
  });

  it('validates allowed hosts and origins', () => {
    expect(isAllowedHost('127.0.0.1:47831', 47831)).toBe(true);
    expect(isAllowedHost('localhost:47831', 47831)).toBe(true);
    expect(isAllowedHost('evil.example:47831', 47831)).toBe(false);
    expect(isAllowedHost(undefined, 47831)).toBe(false);
    expect(isAllowedOrigin('http://127.0.0.1:47831', 47831)).toBe(true);
    expect(isAllowedOrigin('http://localhost:47831', 47831)).toBe(true);
    expect(isAllowedOrigin('https://evil.example', 47831)).toBe(false);
  });

  it('rejects requests with a non-loopback Host header', async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: server.port,
          path: '/health',
          method: 'GET',
          headers: { host: 'evil.example' },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(403);
  });

  it('serves the extension health endpoint and rejects browser origins', async () => {
    const health = await fetch(`${server.url}/health`, {
      headers: { origin: `chrome-extension://${EXTENSION_ID}` },
    });
    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toMatchObject({ service: 'openscout', auth: 'unpaired' });

    const browserOrigin = await fetch(`${server.url}/health`, {
      headers: { origin: server.url },
    });
    expect(browserOrigin.status).toBe(403);
  });

  it('requires the session cookie for UI routes', async () => {
    const root = await fetch(`${server.url}/`, { redirect: 'manual' });
    expect(root.status).toBe(401);
    expect(await root.text()).toContain('Unauthorized');
    const auth = await fetch(`${server.url}/auth?token=wrong`, { redirect: 'manual' });
    expect(auth.status).toBe(401);
    const api = await fetch(`${server.url}/api/app/info`, {
      headers: {
        origin: server.url,
        'x-openscout-client': 'web',
      },
    });
    expect(api.status).toBe(401);
  });

  it('serves the SPA with security headers and static assets', async () => {
    const index = await fetch(`${server.url}/`, { headers: { cookie } });
    expect(index.status).toBe(200);
    expect(await index.text()).toContain('OpenScout UI');
    expect(index.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(index.headers.get('x-frame-options')).toBe('DENY');
    expect(index.headers.get('referrer-policy')).toBe('no-referrer');

    const asset = await fetch(`${server.url}/assets/app.js`, { headers: { cookie } });
    expect(asset.status).toBe(200);
    expect(asset.headers.get('cache-control')).toContain('immutable');
    await expect(asset.text()).resolves.toContain('console.log');

    const spaRoute = await fetch(`${server.url}/products/123`, { headers: { cookie } });
    expect(spaRoute.status).toBe(200);
    expect(await spaRoute.text()).toContain('OpenScout UI');

    const missingApi = await fetch(`${server.url}/api/nope`, {
      headers: { cookie, 'x-openscout-client': 'web' },
    });
    expect(missingApi.status).toBe(404);
  });

  it('validates origin, custom header and JSON body on /api routes', async () => {
    const baseHeaders = {
      cookie,
      'content-type': 'application/json',
      origin: server.url,
      'x-openscout-client': 'web',
    };
    const badOrigin = await fetch(`${server.url}/api/research/plan`, {
      method: 'POST',
      headers: { ...baseHeaders, origin: 'https://evil.example' },
      body: JSON.stringify({}),
    });
    expect(badOrigin.status).toBe(403);

    const noClient = await fetch(`${server.url}/api/research/plan`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', origin: server.url },
      body: JSON.stringify({}),
    });
    expect(noClient.status).toBe(403);

    const badJson = await fetch(`${server.url}/api/research/plan`, {
      method: 'POST',
      headers: baseHeaders,
      body: '{oops',
    });
    expect(badJson.status).toBe(400);
    await expect(badJson.json()).resolves.toMatchObject({
      error: { code: 'INVALID_INPUT' },
    });
  });

  it('serves REST resources and returns structured errors', async () => {
    const headers = {
      cookie,
      'content-type': 'application/json',
      origin: server.url,
      'x-openscout-client': 'web',
    };
    const info = await fetch(`${server.url}/api/app/info`, { headers });
    expect(info.status).toBe(200);
    await expect(info.json()).resolves.toEqual({
      name: 'OpenScout',
      version: '0.2.0',
      isPackaged: false,
      platform: process.platform,
      userDataPath: dataDir,
    });

    const invalid = await fetch(`${server.url}/api/research/plan`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    expect(invalid.status).toBe(400);
    await expect(invalid.json()).resolves.toMatchObject({
      error: { code: 'INVALID_INPUT' },
    });

    const notImplemented = await fetch(`${server.url}/api/research/plan`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        productId: 'p1',
        marketId: 'm1',
        goal: 'plan',
        maxSteps: 1,
      }),
    });
    expect(notImplemented.status).toBe(501);
    await expect(notImplemented.json()).resolves.toMatchObject({
      error: { code: 'NOT_IMPLEMENTED' },
    });
  });

  it('streams UI events over /ws/ui and rejects unauthenticated upgrades', async () => {
    const wsUrl = `${server.url.replace('http', 'ws')}/ws/ui`;
    await waitForRejectedUpgrade(wsUrl);
    await waitForRejectedUpgrade(wsUrl, { cookie, origin: 'https://evil.example' });
    await waitForRejectedUpgrade(wsUrl, { origin: server.url });

    const ws = new WebSocket(wsUrl, { headers: { cookie, origin: server.url } });
    const buffered: Record<string, unknown>[] = [];
    const waiters: Array<(message: Record<string, unknown>) => void> = [];
    ws.on('message', (data) => {
      const message = JSON.parse(data.toString()) as Record<string, unknown>;
      const waiter = waiters.shift();
      if (waiter !== undefined) waiter(message);
      else buffered.push(message);
    });
    const nextMessage = (): Promise<Record<string, unknown>> => {
      const queued = buffered.shift();
      if (queued !== undefined) return Promise.resolve(queued);
      return new Promise((resolve) => waiters.push(resolve));
    };
    await waitForOpen(ws);
    const ready = await nextMessage();
    expect(ready).toEqual({ type: 'ready' });

    server.events.publish('extension.statusChanged', { auth: 'unpaired' });
    await expect(nextMessage()).resolves.toEqual({
      type: 'event',
      event: 'extension.statusChanged',
      payload: { auth: 'unpaired' },
    });

    // Pairing requests are broadcast to UI clients and can be answered via HTTP.
    const begin = server.runtime.container.pairing.beginPairing(EXTENSION_ID, '1.0.0');
    expect(begin.kind).toBe('pending');
    if (begin.kind !== 'pending') return;
    await expect(nextMessage()).resolves.toMatchObject({
      type: 'event',
      event: 'extension.pairingRequest',
      payload: { extensionId: EXTENSION_ID },
    });
    const response = await fetch(`${server.url}/api/extension/pairing/respond`, {
      method: 'POST',
      headers: {
        cookie,
        'content-type': 'application/json',
        origin: server.url,
        'x-openscout-client': 'web',
      },
      body: JSON.stringify({ requestId: begin.request.requestId, approve: true }),
    });
    await expect(response.json()).resolves.toMatchObject({ ok: true });
    await expect(begin.decision).resolves.toMatchObject({ approved: true });

    ws.close();
  });

  it('routes extension /ws upgrades to the channel server', async () => {
    const wsUrl = `${server.url.replace('http', 'ws')}/ws`;
    await waitForRejectedUpgrade(wsUrl);
    await waitForRejectedUpgrade(wsUrl, { origin: server.url });
    const ws = new WebSocket(wsUrl, {
      headers: { origin: `chrome-extension://${EXTENSION_ID}` },
    });
    await waitForOpen(ws);
    ws.close();
  });

  it('returns 404 for unknown report files', async () => {
    const response = await fetch(`${server.url}/api/reports/missing/file`, {
      headers: { cookie },
    });
    expect(response.status).toBe(404);
  });
});
