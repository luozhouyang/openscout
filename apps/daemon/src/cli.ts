import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

import {
  DAEMON_VERSION,
  DEFAULT_PORT,
  defaultUserDataDir,
  defaultWebDir,
  parsePort,
} from './config.ts';
import {
  autostartFilePath,
  disableAutostart,
  enableAutostart,
  isAutostartEnabled,
  stopAutostartRuntime,
} from './autostart.ts';
import { startDaemonServer, type DaemonServer } from './server.ts';
import { clearState, isProcessAlive, readState, writeState } from './state.ts';

interface ParsedArgs {
  command: string;
  rest: string[];
  port?: number;
  dataDir?: string;
  webDir?: string;
  noOpen: boolean;
  help: boolean;
}

const HELP = `OpenScout daemon CLI

Usage:
  openscout serve [--port 47831] [--data-dir DIR] [--web-dir DIR] [--no-open]
  openscout status [--data-dir DIR]
  openscout open [--data-dir DIR]
  openscout stop [--data-dir DIR]
  openscout autostart <enable|disable|status> [--data-dir DIR] [--port 47831]
  openscout version
  openscout help

Environment:
  OPEN_SCOUT_DATA_DIR   Override the data directory
  OPEN_SCOUT_WEB_DIR    Override the built web UI directory
  OPEN_SCOUT_PORT       Override the default port
  OPEN_SCOUT_NO_OPEN    Set to 1 to never open a browser automatically
`;

function parseArgs(argv: string[]): ParsedArgs {
  const command = argv[0] ?? 'help';
  const result: ParsedArgs = {
    command,
    rest: [],
    noOpen: process.env.OPEN_SCOUT_NO_OPEN === '1',
    help: command === 'help' || command === '--help' || command === '-h',
  };
  const args = argv.slice(1);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    if (arg === '--port') {
      result.port = parsePort(args[index + 1], DEFAULT_PORT);
      index += 1;
    } else if (arg === '--data-dir') {
      result.dataDir = resolve(args[index + 1] ?? '');
      index += 1;
    } else if (arg === '--web-dir') {
      result.webDir = resolve(args[index + 1] ?? '');
      index += 1;
    } else if (arg === '--no-open') {
      result.noOpen = true;
    } else if (arg === '--help' || arg === '-h') {
      result.help = true;
    } else {
      result.rest.push(arg);
    }
  }
  if (result.dataDir === undefined && process.env.OPEN_SCOUT_DATA_DIR !== undefined) {
    result.dataDir = resolve(process.env.OPEN_SCOUT_DATA_DIR);
  }
  if (result.webDir === undefined && process.env.OPEN_SCOUT_WEB_DIR !== undefined) {
    result.webDir = resolve(process.env.OPEN_SCOUT_WEB_DIR);
  }
  if (result.port === undefined && process.env.OPEN_SCOUT_PORT !== undefined) {
    result.port = parsePort(process.env.OPEN_SCOUT_PORT, DEFAULT_PORT);
  }
  return result;
}

function openBrowser(url: string): void {
  if (process.env.OPEN_SCOUT_NO_OPEN === '1') return;
  try {
    if (process.platform === 'darwin') {
      spawn('open', [url], { stdio: 'ignore', detached: true }).unref();
    } else if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true }).unref();
    } else {
      spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref();
    }
  } catch {
    // Opening a browser is best-effort; the printed URL is always available.
  }
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  return !isProcessAlive(pid);
}

async function runServe(args: ParsedArgs): Promise<void> {
  const dataDir = args.dataDir ?? defaultUserDataDir();
  const webDir = args.webDir ?? defaultWebDir();
  const port = args.port ?? DEFAULT_PORT;

  const existing = await readState(dataDir);
  if (existing !== undefined && isProcessAlive(existing.pid)) {
    console.log(`OpenScout daemon is already running (pid ${existing.pid})`);
    console.log(`Web UI: ${existing.url}`);
    console.log(`Login URL: ${existing.authUrl}`);
    if (!args.noOpen) openBrowser(existing.authUrl);
    return;
  }
  if (existing !== undefined) {
    await clearState(dataDir);
  }

  let server: DaemonServer;
  try {
    server = await startDaemonServer({
      port,
      dataDir,
      webDir,
      appVersion: DAEMON_VERSION,
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'EADDRINUSE') {
      console.error(
        `Port ${port} is already in use. Stop the other process or start with --port <port>.`,
      );
    } else {
      console.error(error instanceof Error ? error.message : String(error));
    }
    process.exitCode = 1;
    return;
  }

  await writeState(dataDir, {
    version: 1,
    pid: process.pid,
    host: server.host,
    port: server.port,
    url: server.url,
    authUrl: server.authUrl,
    dataDir,
    startedAt: new Date().toISOString(),
  });

  console.log('OpenScout daemon started');
  console.log(`PID: ${process.pid}`);
  console.log(`Web UI: ${server.url}`);
  console.log(`Login URL: ${server.authUrl}`);
  console.log(`Data dir: ${dataDir}`);
  console.log(`Web assets: ${webDir}`);

  if (!args.noOpen) openBrowser(server.authUrl);

  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    console.log(`\nReceived ${signal}, stopping OpenScout daemon...`);
    void server
      .stop()
      .catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : String(error));
      })
      .finally(async () => {
        await clearState(dataDir, process.pid);
        process.exit(0);
      });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

async function runStatus(args: ParsedArgs): Promise<void> {
  const dataDir = args.dataDir ?? defaultUserDataDir();
  const autostart = await isAutostartEnabled({ dataDir }).catch(() => false);
  const state = await readState(dataDir);
  if (state === undefined || !isProcessAlive(state.pid)) {
    if (state !== undefined) await clearState(dataDir);
    console.log('OpenScout daemon: stopped');
    console.log(`Data dir: ${dataDir}`);
    console.log(`Autostart: ${autostart ? 'enabled' : 'disabled'}`);
    process.exitCode = 1;
    return;
  }

  let health: { auth?: string; appVersion?: string } | undefined;
  try {
    const response = await fetch(`${state.url}/health`, {
      signal: AbortSignal.timeout(1500),
    });
    if (response.ok) {
      health = (await response.json()) as { auth?: string; appVersion?: string };
    }
  } catch {
    // Process is alive but the HTTP server did not answer the probe.
  }

  console.log('OpenScout daemon: running');
  console.log(`PID: ${state.pid}`);
  console.log(`Port: ${state.port}`);
  console.log(`Web UI: ${state.url}`);
  console.log(`Login URL: ${state.authUrl}`);
  console.log(`Data dir: ${state.dataDir}`);
  console.log(`Started: ${state.startedAt}`);
  console.log(`Version: ${health?.appVersion ?? DAEMON_VERSION}`);
  console.log(`Extension pairing: ${health?.auth ?? 'unknown'}`);
  console.log(`Autostart: ${autostart ? 'enabled' : 'disabled'}`);
}

async function runOpen(args: ParsedArgs): Promise<void> {
  const dataDir = args.dataDir ?? defaultUserDataDir();
  const state = await readState(dataDir);
  if (state === undefined || !isProcessAlive(state.pid)) {
    console.error('OpenScout daemon is not running. Start it with "openscout serve".');
    process.exitCode = 1;
    return;
  }
  console.log(`Web UI: ${state.url}`);
  console.log(`Login URL: ${state.authUrl}`);
  openBrowser(state.authUrl);
}

async function runStop(args: ParsedArgs): Promise<void> {
  const dataDir = args.dataDir ?? defaultUserDataDir();
  const state = await readState(dataDir);
  if (state === undefined || !isProcessAlive(state.pid)) {
    await clearState(dataDir);
    console.log('OpenScout daemon is not running');
    return;
  }
  if (await isAutostartEnabled({ dataDir }).catch(() => false)) {
    await stopAutostartRuntime({ dataDir });
  }
  try {
    process.kill(state.pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
  const exited = await waitForExit(state.pid, 5_000);
  await clearState(dataDir, state.pid);
  console.log(exited ? 'OpenScout daemon stopped' : `Sent SIGTERM to pid ${state.pid}`);
}

async function runAutostart(args: ParsedArgs): Promise<void> {
  const action = args.rest[0] ?? 'status';
  const dataDir = args.dataDir ?? defaultUserDataDir();
  const port = args.port ?? DEFAULT_PORT;
  const options = { dataDir, port };
  if (action === 'enable') {
    const state = await readState(dataDir);
    if (state !== undefined && isProcessAlive(state.pid)) {
      try {
        process.kill(state.pid, 'SIGTERM');
      } catch {
        // ignore
      }
      await waitForExit(state.pid, 5_000);
      await clearState(dataDir, state.pid);
    }
    const path = await enableAutostart(options);
    console.log('OpenScout autostart enabled');
    console.log(`Service definition: ${path}`);
    console.log(
      'Run "openscout status" to verify the daemon; it will start automatically at login.',
    );
    return;
  }
  if (action === 'disable') {
    const path = await disableAutostart(options);
    console.log('OpenScout autostart disabled');
    console.log(`Removed: ${path}`);
    return;
  }
  if (action === 'status') {
    const enabled = await isAutostartEnabled(options);
    let path: string | undefined;
    try {
      path = autostartFilePath(options);
    } catch {
      path = undefined;
    }
    console.log(`Autostart: ${enabled ? 'enabled' : 'disabled'}`);
    if (path !== undefined) console.log(`Service definition: ${path}`);
    return;
  }
  console.error('Usage: openscout autostart <enable|disable|status>');
  process.exitCode = 1;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }
  switch (args.command) {
    case 'serve':
      await runServe(args);
      return;
    case 'status':
      await runStatus(args);
      return;
    case 'open':
      await runOpen(args);
      return;
    case 'stop':
      await runStop(args);
      return;
    case 'autostart':
      await runAutostart(args);
      return;
    case 'version':
    case '--version':
    case '-v':
      console.log(DAEMON_VERSION);
      return;
    default:
      console.error(`Unknown command: ${args.command}\n`);
      console.log(HELP);
      process.exitCode = 1;
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

export { parseArgs };
