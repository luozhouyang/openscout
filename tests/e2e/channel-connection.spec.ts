import { chromium, expect, test, type BrowserContext, type Worker } from '@playwright/test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { CHANNEL_PORT } from '@product-scout/contracts';

import {
  PairingManager,
  type AuthResult,
  type PairingRequest,
} from '../../apps/desktop/src/main/channel/pairing.ts';
import { startChannelServer } from '../../apps/desktop/src/main/channel/server.ts';
import { ChannelStateStore } from '../../apps/desktop/src/main/channel/state-store.ts';
import {
  ChannelPortLockError,
  acquireChannelPortLock,
  type ChannelPortLock,
} from './channel-port-lock.ts';

/**
 * Channel pairing E2E.
 *
 * Starts the real desktop channel server on the production port and loads the
 * built extension into a real Chromium. The first connection must raise exactly
 * one pairing request, which the test approves; the extension then persists the
 * token in `storage.local`. Restarting Chromium against the same profile starts
 * a service worker with no in-memory pairing state, so the second connection
 * proves the token was read back from storage: it authenticates through the
 * stored token without another pairing request.
 *
 * It skips (rather than fails) when the extension build, a Playwright Chromium
 * binary or the loopback port is unavailable, so a machine that never built the
 * extension, or is currently running the desktop app, can still run the suite.
 */

const EXTENSION_DIR = path.resolve(process.cwd(), 'apps/extension/dist/chrome-mv3');
const EXTENSION_E2E_TIMEOUT_MS = 120_000;
const PAIRING_TOKEN = 'a'.repeat(64);

interface ChromeStorageApi {
  storage: {
    local: {
      get(key: string): Promise<Record<string, unknown>>;
    };
  };
}

/** Counts successful token handshakes separately from pairing approvals. */
class CountingPairingManager extends PairingManager {
  tokenAuthentications = 0;

  override async authenticate(extensionId: string, token?: string): Promise<AuthResult> {
    const result = await super.authenticate(extensionId, token);
    if (result.kind === 'ok') {
      this.tokenAuthentications += 1;
    }
    return result;
  }
}

function chromiumAvailable(): boolean {
  try {
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
}

function isUnavailableLaunchError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /ENOENT|Executable doesn't exist|not found|Missing X server|cannot open display|missing dependencies|browser was not found/i.test(
    message,
  );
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

test('pairs once and reconnects with the stored token', async () => {
  test.setTimeout(EXTENSION_E2E_TIMEOUT_MS);

  if (!existsSync(path.join(EXTENSION_DIR, 'manifest.json'))) {
    test.skip(
      true,
      'Extension build is missing. Run `pnpm --filter @product-scout/extension build` first.',
    );
    return;
  }
  if (!chromiumAvailable()) {
    test.skip(
      true,
      'Playwright Chromium is not installed; skipping the channel E2E instead of downloading a browser.',
    );
    return;
  }
  let portLock: ChannelPortLock;
  try {
    portLock = await acquireChannelPortLock({ owner: 'channel-connection' });
  } catch (error) {
    if (error instanceof ChannelPortLockError) {
      test.skip(true, error.message);
      return;
    }
    throw error;
  }

  if (!(await isPortFree(CHANNEL_PORT))) {
    await portLock.release();
    test.skip(
      true,
      `Port ${CHANNEL_PORT} is already in use. Quit the desktop app before running this spec.`,
    );
    return;
  }

  const root = await mkdtemp(path.join(tmpdir(), 'pi-channel-e2e-'));
  const pairing = new CountingPairingManager({
    store: new ChannelStateStore(path.join(root, 'channel', 'state.json')),
    createToken: () => PAIRING_TOKEN,
  });
  await pairing.load();

  let pairingRequests = 0;
  pairing.on('pairingRequest', (request: PairingRequest) => {
    pairingRequests += 1;
    void pairing.respondToPairing(request.requestId, true);
  });

  const server = await startChannelServer({
    port: CHANNEL_PORT,
    pairing,
    appVersion: '0.1.0',
    onEnvelope: () => undefined,
  }).catch(async (error: unknown) => {
    await rm(root, { recursive: true, force: true });
    await portLock.release();
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      test.skip(
        true,
        `Port ${CHANNEL_PORT} became busy. Quit the desktop app before running this spec.`,
      );
      return undefined;
    }
    throw error;
  });
  if (server === undefined) {
    return;
  }

  const profileDir = path.join(root, 'profile');

  /** Launches Chromium with the built extension and returns its worker. */
  const launchExtension = async (): Promise<{ context: BrowserContext; worker: Worker }> => {
    const context = await chromium.launchPersistentContext(profileDir, {
      headless: false,
      args: [
        `--disable-extensions-except=${EXTENSION_DIR}`,
        `--load-extension=${EXTENSION_DIR}`,
        '--no-first-run',
        '--no-default-browser-check',
      ],
    });
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    return { context, worker };
  };

  /** Reads the persisted channel token from the extension's worker. */
  const storedToken = (worker: Worker): Promise<unknown> =>
    worker.evaluate(async () => {
      const chromeApi = (globalThis as unknown as { chrome?: ChromeStorageApi }).chrome;
      if (chromeApi === undefined) {
        return undefined;
      }
      const value = await chromeApi.storage.local.get('channel.token');
      return value['channel.token'];
    });

  let context: BrowserContext | undefined;

  try {
    try {
      const first = await launchExtension();
      context = first.context;

      // The token is only written after the desktop approves pairing, so this
      // also waits for the first connection to reach `channel.ready`.
      await expect.poll(() => storedToken(first.worker), { timeout: 45_000 }).toBe(PAIRING_TOKEN);

      const pairedRequests = pairingRequests;
      const authenticationsBeforeRestart = pairing.tokenAuthentications;
      expect(pairedRequests).toBeGreaterThanOrEqual(1);
      await expect.poll(() => server.getStatus().connected, { timeout: 15_000 }).toBe(true);

      // Restart Chromium against the same profile: the new service worker has
      // no in-memory pairing state, so only `storage.local` supplies the token.
      await context.close();
      context = undefined;

      const second = await launchExtension();
      context = second.context;

      // A fresh token handshake can only succeed by reusing the stored token.
      await expect
        .poll(() => pairing.tokenAuthentications, { timeout: 45_000 })
        .toBeGreaterThan(authenticationsBeforeRestart);
      await expect.poll(() => storedToken(second.worker), { timeout: 15_000 }).toBe(PAIRING_TOKEN);
      await expect.poll(() => server.getStatus().connected, { timeout: 15_000 }).toBe(true);

      // No second approval means the token was reused, not re-paired.
      expect(pairingRequests).toBe(pairedRequests);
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
    await server.close();
    await rm(root, { recursive: true, force: true });
    await portLock.release();
  }
});
