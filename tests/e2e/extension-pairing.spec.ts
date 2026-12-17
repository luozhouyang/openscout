import { chromium, expect, test, type BrowserContext, type Worker } from '@playwright/test';
import {
  execFile,
  spawn,
  spawnSync,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

import {
  EXTENSION_DIR,
  PROJECT_ROOT,
  extensionUnavailableReason,
  isUnavailableLaunchError,
} from './extension-harness.ts';

/**
 * Channel pairing E2E.
 *
 * Starts the real Go desktop channel server on the production loopback port
 * and loads the built extension into a real Chromium. A small loopback control
 * API stands in for the desktop approval dialog so the test can approve or
 * deny the pending request. The approve case also restarts Chromium against
 * the same profile to prove the extension reuses its persisted pairing token
 * without another approval.
 *
 * Run alone because the extension CSP only allows the shared port 47831:
 *   pnpm exec playwright test tests/e2e/extension-pairing.spec.ts --workers=1
 */

test.describe.configure({ mode: 'serial' });

const CHANNEL_PORT = 47831;
const E2E_TIMEOUT_MS = 120_000;
const execFileAsync = promisify(execFile);

interface PairingRequestPayload {
  requestId: string;
  extensionId: string;
  extensionVersion: string;
  requestedAt: string;
}

interface ChannelStatusPayload {
  installed: boolean;
  connected: boolean;
  extensionId?: string;
  extensionVersion?: string;
  lastSeenAt?: string;
  port?: number;
  auth: string;
  pendingRequest?: PairingRequestPayload;
}

interface HelperStatus {
  status: ChannelStatusPayload;
  pairingRequests: number;
  desktopFocusRequests: number;
}

interface ChannelHelper {
  status(): Promise<HelperStatus>;
  approve(): Promise<void>;
  deny(): Promise<void>;
  stop(): Promise<void>;
}

interface ChromeStorageApi {
  storage: {
    local: {
      get(keys: string | string[] | null): Promise<Record<string, unknown>>;
    };
  };
}

let helperBinaryPath: string | undefined;
let helperBuildRoot: string | undefined;

async function ensureHelperBinary(): Promise<string> {
  if (helperBinaryPath !== undefined) {
    return helperBinaryPath;
  }
  helperBuildRoot = await mkdtemp(path.join(tmpdir(), 'openscout-channel-helper-'));
  const target = path.join(helperBuildRoot, 'channel-e2e');
  await execFileAsync('go', ['build', '-o', target, './cmd/channel-e2e'], {
    cwd: path.join(PROJECT_ROOT, 'apps', 'desktop'),
  });
  helperBinaryPath = target;
  return target;
}

function goAvailable(): boolean {
  return spawnSync('go', ['version'], { stdio: 'ignore' }).status === 0;
}

/** Probes the loopback port without keeping it bound. */
function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => {
      resolve(false);
    });
    probe.once('listening', () => {
      probe.close(() => resolve(true));
    });
    probe.listen(port, '127.0.0.1');
  });
}

async function prerequisitesReady(): Promise<boolean> {
  const unavailable = extensionUnavailableReason();
  if (unavailable !== undefined) {
    test.skip(true, unavailable);
    return false;
  }
  if (!goAvailable()) {
    test.skip(true, 'Go toolchain is not installed; skipping pairing E2E.');
    return false;
  }
  if (!(await isPortFree(CHANNEL_PORT))) {
    test.skip(
      true,
      `Channel port ${CHANNEL_PORT} is in use. Close the OpenScout desktop app before running the pairing E2E.`,
    );
    return false;
  }
  return true;
}

function startChannelHelper(root: string): Promise<ChannelHelper> {
  return new Promise((resolve, reject) => {
    void (async () => {
      try {
        const binary = await ensureHelperBinary();
        const stateFile = path.join(root, 'state.json');
        const child: ChildProcessWithoutNullStreams = spawn(
          binary,
          ['--port', String(CHANNEL_PORT), '--state-file', stateFile],
          { stdio: ['pipe', 'pipe', 'pipe'] },
        );
        let stderr = '';
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString();
        });

        const ready = await new Promise<{ controlPort: number }>((resolveReady, rejectReady) => {
          const timer = setTimeout(() => {
            child.kill('SIGKILL');
            rejectReady(new Error(`Timed out waiting for channel helper. stderr: ${stderr}`));
          }, 15_000);
          child.once('exit', (code, signal) => {
            clearTimeout(timer);
            rejectReady(
              new Error(
                `Channel helper exited before ready (code=${code ?? 'null'}, signal=${signal ?? 'null'}). stderr: ${stderr}`,
              ),
            );
          });
          const lines = createInterface({ input: child.stdout });
          lines.once('line', (line) => {
            clearTimeout(timer);
            try {
              const parsed = JSON.parse(line) as { controlPort?: unknown };
              if (typeof parsed.controlPort !== 'number') {
                throw new Error(`Missing controlPort in helper ready line: ${line}`);
              }
              resolveReady({ controlPort: parsed.controlPort });
            } catch (error) {
              rejectReady(error instanceof Error ? error : new Error(String(error)));
            }
          });
        });

        const baseUrl = `http://127.0.0.1:${ready.controlPort}`;
        const requestJSON = async <T>(pathname: string, method = 'GET'): Promise<T> => {
          const response = await fetch(`${baseUrl}${pathname}`, { method });
          const body = (await response.json()) as T & { error?: string };
          if (!response.ok) {
            throw new Error(
              body.error ?? `Helper ${method} ${pathname} failed: ${response.status}`,
            );
          }
          return body;
        };

        resolve({
          status: () => requestJSON<HelperStatus>('/status'),
          approve: async () => {
            await requestJSON('/approve', 'POST');
          },
          deny: async () => {
            await requestJSON('/deny', 'POST');
          },
          stop: async () => {
            if (child.exitCode !== null) {
              return;
            }
            child.kill('SIGTERM');
            const exited = once(child, 'exit');
            const timeout = new Promise<void>((resolveTimeout) => {
              const timer = setTimeout(() => {
                if (child.exitCode === null) {
                  child.kill('SIGKILL');
                }
                resolveTimeout();
              }, 2_000);
              timer.unref();
            });
            await Promise.race([exited, timeout]);
          },
        });
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    })();
  });
}

async function launchExtensionWithProfile(
  profileDir: string,
): Promise<{ context: BrowserContext; worker: Worker }> {
  const context = await chromium.launchPersistentContext(profileDir, {
    headless: false,
    args: [
      `--disable-extensions-except=${EXTENSION_DIR}`,
      `--load-extension=${EXTENSION_DIR}`,
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent('serviceworker', { timeout: 20_000 }));
  return { context, worker };
}

async function waitForStoredToken(worker: Worker, timeoutMs = 45_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const token = await storedToken(worker);
    if (token !== undefined) {
      return token;
    }
    if (Date.now() >= deadline) {
      throw new Error('Timed out waiting for the extension to store its channel token');
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

/** Reads the persisted channel token from the extension's service worker. */
function storedToken(worker: Worker): Promise<string | undefined> {
  return worker.evaluate(async () => {
    const chromeApi = (globalThis as unknown as { chrome?: ChromeStorageApi }).chrome;
    if (chromeApi === undefined) {
      return undefined;
    }
    const value = await chromeApi.storage.local.get(null);
    const token = value['channel.token'];
    return typeof token === 'string' ? token : undefined;
  });
}

test.afterAll(async () => {
  if (helperBuildRoot !== undefined) {
    await rm(helperBuildRoot, { recursive: true, force: true });
    helperBuildRoot = undefined;
    helperBinaryPath = undefined;
  }
});

test('approves the first pairing and reconnects with the stored token', async () => {
  test.setTimeout(E2E_TIMEOUT_MS);
  const root = await mkdtemp(path.join(tmpdir(), 'openscout-pairing-e2e-'));
  let helper: ChannelHelper | undefined;
  let context: BrowserContext | undefined;

  try {
    if (!(await prerequisitesReady())) {
      return;
    }
    helper = await startChannelHelper(root);
    const profileDir = path.join(root, 'profile');

    try {
      const first = await launchExtensionWithProfile(profileDir);
      context = first.context;

      await expect
        .poll(async () => (await helper!.status()).status.pendingRequest?.requestId, {
          timeout: 45_000,
        })
        .toBeTruthy();
      const pendingStatus = await helper.status();
      expect(pendingStatus.status.auth).toBe('pending');
      expect(pendingStatus.pairingRequests).toBeGreaterThanOrEqual(1);
      const extensionId = new URL(first.worker.url()).host;
      expect(pendingStatus.status.pendingRequest?.extensionId).toBe(extensionId);
      expect(pendingStatus.status.pendingRequest?.extensionVersion).toBe('0.1.0');

      await helper.approve();

      const token = await waitForStoredToken(first.worker);
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      await expect
        .poll(async () => (await helper!.status()).status.connected, { timeout: 15_000 })
        .toBe(true);
      await expect
        .poll(async () => (await helper!.status()).status.auth, { timeout: 15_000 })
        .toBe('paired');
      const pairedStatus = await helper.status();
      expect(pairedStatus.status.pendingRequest).toBeUndefined();
      expect(pairedStatus.status.extensionId).toBe(extensionId);
      expect(pairedStatus.pairingRequests).toBe(pendingStatus.pairingRequests);

      const persisted = JSON.parse(await readFile(path.join(root, 'state.json'), 'utf8')) as {
        token?: string;
        extensionId?: string;
      };
      expect(persisted.token).toBe(token);
      expect(persisted.extensionId).toBe(extensionId);

      // Restart Chromium against the same profile: the new service worker has
      // no in-memory pairing state, so only storage.local supplies the token.
      await context.close();
      context = undefined;

      const second = await launchExtensionWithProfile(profileDir);
      context = second.context;

      await expect
        .poll(async () => (await helper!.status()).status.connected, { timeout: 45_000 })
        .toBe(true);
      expect(await storedToken(second.worker)).toBe(token);
      const reconnectedStatus = await helper.status();
      expect(reconnectedStatus.status.pendingRequest).toBeUndefined();
      expect(reconnectedStatus.pairingRequests).toBe(pendingStatus.pairingRequests);
    } catch (error) {
      if (context === undefined && isUnavailableLaunchError(error)) {
        test.skip(
          true,
          `Chromium could not launch in this environment: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return;
      }
      throw error;
    }
  } finally {
    await context?.close().catch(() => undefined);
    await helper?.stop().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

test('switches to the desktop app from the connected extension popup', async () => {
  test.setTimeout(E2E_TIMEOUT_MS);
  const root = await mkdtemp(path.join(tmpdir(), 'openscout-pairing-focus-e2e-'));
  let helper: ChannelHelper | undefined;
  let context: BrowserContext | undefined;

  try {
    if (!(await prerequisitesReady())) {
      return;
    }
    helper = await startChannelHelper(root);
    const profileDir = path.join(root, 'profile');

    try {
      const first = await launchExtensionWithProfile(profileDir);
      context = first.context;
      const extensionId = new URL(first.worker.url()).host;

      await expect
        .poll(async () => (await helper!.status()).status.pendingRequest?.requestId, {
          timeout: 45_000,
        })
        .toBeTruthy();
      await helper.approve();
      await expect
        .poll(async () => (await helper!.status()).status.connected, { timeout: 15_000 })
        .toBe(true);

      const popup = await context.newPage();
      await popup.goto(`chrome-extension://${extensionId}/popup.html`);
      const switchButton = popup.getByRole('button', {
        name: /切换到桌面应用|Switch to desktop app/,
      });
      await expect(switchButton).toBeVisible({ timeout: 20_000 });
      await switchButton.click();

      await expect
        .poll(async () => (await helper!.status()).desktopFocusRequests, { timeout: 15_000 })
        .toBeGreaterThanOrEqual(1);
      expect((await helper.status()).status.connected).toBe(true);
    } catch (error) {
      if (context === undefined && isUnavailableLaunchError(error)) {
        test.skip(
          true,
          `Chromium could not launch in this environment: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return;
      }
      throw error;
    }
  } finally {
    await context?.close().catch(() => undefined);
    await helper?.stop().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

test('denies pairing and leaves the extension unpaired', async () => {
  test.setTimeout(E2E_TIMEOUT_MS);
  const root = await mkdtemp(path.join(tmpdir(), 'openscout-pairing-deny-e2e-'));
  let helper: ChannelHelper | undefined;
  let context: BrowserContext | undefined;

  try {
    if (!(await prerequisitesReady())) {
      return;
    }
    helper = await startChannelHelper(root);
    const profileDir = path.join(root, 'profile');

    try {
      const first = await launchExtensionWithProfile(profileDir);
      context = first.context;

      await expect
        .poll(async () => (await helper!.status()).status.pendingRequest?.requestId, {
          timeout: 45_000,
        })
        .toBeTruthy();
      const extensionId = new URL(first.worker.url()).host;
      const pending = (await helper.status()).status.pendingRequest;
      expect(pending?.extensionId).toBe(extensionId);

      await helper.deny();

      await expect
        .poll(async () => (await helper!.status()).status.pendingRequest ?? null, {
          timeout: 10_000,
        })
        .toBeNull();
      const deniedStatus = await helper.status();
      expect(deniedStatus.status.auth).toBe('unpaired');
      expect(deniedStatus.status.connected).toBe(false);
      expect(await storedToken(first.worker)).toBeUndefined();
    } catch (error) {
      if (context === undefined && isUnavailableLaunchError(error)) {
        test.skip(
          true,
          `Chromium could not launch in this environment: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return;
      }
      throw error;
    }
  } finally {
    await context?.close().catch(() => undefined);
    await helper?.stop().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});
