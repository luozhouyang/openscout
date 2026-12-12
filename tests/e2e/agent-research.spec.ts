import { _electron as electron, expect, test } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { CORE_TOOL_NAMES } from '../../packages/mcp-server/src/toolset.ts';
import {
  MOCK_ANSWER,
  startMockOpenAIServer,
  type MockOpenAIServer,
} from '../fixtures/agent/mock-openai-server.ts';
import { switchToEnglish } from './locale.ts';

/**
 * End-to-end research chat: the renderer's `IpcChatTransport` drives the real
 * `AgentService`, an OpenAI-compatible stub streams the answer, and the session
 * is read back from history after the run.
 *
 * The desktop now wires the in-process MCP client with the default core budget,
 * so the request advertises the 15 core tools plus the in-process `load_skill`.
 * A pass-through proxy captures that request body and asserts the advertised
 * tools without depending on a live LLM. Tool-call
 * cards and the plan timeline still need a stub that returns a tool call; that
 * is deliberately left to a dedicated test rather than simulated here.
 */

const PROJECT_ROOT = process.cwd();
const MAIN_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'main', 'index.js');
const RENDERER_ENTRY = join(PROJECT_ROOT, 'apps', 'desktop', 'out', 'renderer', 'index.html');
const GOAL = 'Find botanical wall art niches';

interface CapturedChatRequest {
  tools?: unknown;
}

interface CapturingProxy {
  /** Origin including the port, without a trailing slash. */
  url: string;
  lastRequest: () => CapturedChatRequest | undefined;
  close: () => Promise<void>;
}

function advertisedToolNames(request: CapturedChatRequest | undefined): string[] {
  const tools = request?.tools;
  if (Array.isArray(tools)) {
    return tools.flatMap((entry) => {
      if (typeof entry !== 'object' || entry === null) return [];
      const candidate = entry as { name?: unknown; function?: { name?: unknown } };
      const name = candidate.function?.name ?? candidate.name;
      return typeof name === 'string' ? [name] : [];
    });
  }
  if (typeof tools === 'object' && tools !== null) {
    return Object.keys(tools);
  }
  return [];
}

/**
 * Records the chat-completions body while streaming the mock server's response
 * back unchanged. This is the only way the E2E can observe the tool registry:
 * the preload API intentionally does not expose tool definitions.
 */
async function startCapturingProxy(targetUrl: string): Promise<CapturingProxy> {
  const target = new URL(targetUrl);
  const requests: CapturedChatRequest[] = [];

  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      try {
        requests.push(JSON.parse(body) as CapturedChatRequest);
      } catch {
        requests.push({});
      }

      const upstream = httpRequest(
        {
          hostname: target.hostname,
          port: target.port,
          path: request.url,
          method: request.method,
          headers: request.headers,
        },
        (upstreamResponse) => {
          response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
          upstreamResponse.pipe(response);
        },
      );
      upstream.on('error', () => {
        if (!response.headersSent) {
          response.writeHead(502, { 'content-type': 'application/json' });
        }
        response.end(JSON.stringify({ error: { message: 'Mock upstream unavailable' } }));
      });
      upstream.end(body);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${address.port}`,
    lastRequest: () => requests[requests.length - 1],
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function desktopRequire(): NodeJS.Require {
  return createRequire(join(PROJECT_ROOT, 'apps', 'desktop', 'package.json'));
}

/**
 * Resolves the Electron executable without requiring the package (requiring it
 * can trigger an install). Returns `undefined` when the binary is absent, which
 * is the signal to skip instead of failing on a machine that never downloaded
 * Electron.
 */
function findElectronExecutable(): string | undefined {
  const resolvers: NodeJS.Require[] = [];
  try {
    resolvers.push(desktopRequire());
  } catch {
    // Fall through to the root resolver below.
  }
  try {
    resolvers.push(createRequire(import.meta.url));
  } catch {
    // Nothing else to try.
  }

  for (const resolver of resolvers) {
    let entry: string;
    try {
      entry = resolver.resolve('electron');
    } catch {
      continue;
    }

    const electronDir = dirname(entry);
    try {
      const relative = readFileSync(join(electronDir, 'path.txt'), 'utf8').trim();
      if (relative.length > 0) {
        const executable = join(electronDir, 'dist', relative);
        if (existsSync(executable)) {
          return executable;
        }
      }
    } catch {
      // No `path.txt`: the postinstall never downloaded the binary.
    }

    const fallbacks =
      process.platform === 'darwin'
        ? ['dist/Electron.app/Contents/MacOS/Electron']
        : process.platform === 'win32'
          ? ['dist/electron.exe']
          : ['dist/electron'];
    for (const fallback of fallbacks) {
      const executable = join(electronDir, fallback);
      if (existsSync(executable)) {
        return executable;
      }
    }
  }

  return undefined;
}

function isUnavailableLaunchError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /ENOENT|Electron failed to install|not found|Missing X server|cannot open display/i.test(
    message,
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test('streams a research answer and keeps the session in history', async () => {
  test.setTimeout(120_000);

  if (!existsSync(MAIN_ENTRY) || !existsSync(RENDERER_ENTRY)) {
    test.skip(
      true,
      'Desktop build output is missing. Run `pnpm --filter @product-scout/desktop build` first.',
    );
    return;
  }

  const executablePath = findElectronExecutable();
  if (executablePath === undefined) {
    test.skip(
      true,
      'Electron binary is unavailable (postinstall did not download it); skipping the live Electron E2E.',
    );
    return;
  }

  const userDataDir = await mkdtemp(join(tmpdir(), 'product-intelligence-agent-e2e-'));
  let server: MockOpenAIServer | undefined;
  let proxy: CapturingProxy | undefined;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;

  try {
    server = await startMockOpenAIServer();
    proxy = await startCapturingProxy(server.url);

    try {
      app = await electron.launch({
        executablePath,
        args: [MAIN_ENTRY, `--user-data-dir=${userDataDir}`],
        env: { ...process.env, PI_USER_DATA_DIR: userDataDir },
      });
    } catch (error) {
      if (isUnavailableLaunchError(error)) {
        test.skip(
          true,
          `Electron could not launch in this environment: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return;
      }
      throw error;
    }

    const page = await app.firstWindow();
    await expect(page).toHaveTitle('Product Intelligence', { timeout: 30_000 });
    await switchToEnglish(page);

    // Configure the provider through the running app's preload API. The key is
    // written to the OS-backed secret store; if that is unavailable (headless
    // CI, locked keychain) the E2E cannot exercise the chat and skips.
    const saved = await page.evaluate(
      async ({ baseUrl }) => {
        try {
          const api = (
            window as unknown as {
              productIntelligence?: {
                invoke: (channel: string, input: unknown) => Promise<unknown>;
              };
            }
          ).productIntelligence;
          if (api === undefined) {
            return { ok: false as const, error: 'preload API is unavailable' };
          }
          await api.invoke('ai.saveProvider', {
            name: 'Mock',
            kind: 'openai_compatible',
            baseUrl,
            model: 'mock',
            apiKey: 'test-key',
            enabled: true,
          });
          return { ok: true as const };
        } catch (error) {
          return {
            ok: false as const,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      },
      { baseUrl: `${proxy.url}/v1` },
    );

    if (!saved.ok) {
      if (/secure storage|stored credentials|credential/i.test(saved.error)) {
        test.skip(true, `Secure storage is unavailable in this environment: ${saved.error}`);
        return;
      }
      throw new Error(`ai.saveProvider failed: ${saved.error}`);
    }

    await page.evaluate(() => {
      window.location.hash = '#/research';
    });
    await expect(
      page.getByRole('heading', { name: 'Start with a research question' }),
    ).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Research sessions' })).toBeVisible();
    await expect(page.getByLabel('Research question or goal')).toBeVisible();

    await page.getByLabel('Research question or goal').fill(GOAL);
    await page.getByLabel('Research question or goal').press('Enter');

    // The text answer is the only success signal available without tools.
    await expect(page.getByText(MOCK_ANSWER, { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(GOAL, { exact: false }).first()).toBeVisible();

    // Reload-independent history: the deep link resumes the run, then the rail
    // reopens it after an explicit new-research reset.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText(MOCK_ANSWER, { exact: true })).toBeVisible({ timeout: 30_000 });

    await page.getByRole('button', { name: 'New research', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Start with a research question' }),
    ).toBeVisible();
    const historyItem = page.getByRole('button', { name: new RegExp(escapeRegExp(GOAL)) });
    await expect(historyItem.first()).toBeVisible({ timeout: 30_000 });

    await historyItem.first().click();
    await expect(page.getByText(GOAL, { exact: false }).first()).toBeVisible();
    await expect(page.getByText(MOCK_ANSWER, { exact: true })).toBeVisible({ timeout: 30_000 });

    // A fresh user-data directory means the default core budget: the 15 core
    // definitions plus `load_skill`, which the desktop adds beside the client's
    // tools. No live model or tool call is required to verify the wiring. The
    // full 37-tool surface is covered by `toolset.test.ts`; flipping this run to
    // it would duplicate the whole launch harness for one assertion.
    const advertised = advertisedToolNames(proxy.lastRequest());
    expect(advertised).toHaveLength(CORE_TOOL_NAMES.length + 1);
    expect(advertised).toEqual(expect.arrayContaining([...CORE_TOOL_NAMES, 'load_skill']));
    expect(advertised).not.toEqual(
      expect.arrayContaining(['create_research_task', 'generate_research_report']),
    );

    // Tool cards and the plan timeline still need a stub that emits a tool
    // call; they are not asserted here instead of being faked.
  } finally {
    if (app !== undefined) {
      await app.close().catch(() => undefined);
    }
    await proxy?.close();
    await server?.close();
    await rm(userDataDir, { recursive: true, force: true });
  }
});
