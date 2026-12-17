import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_PORT, findRepoRoot } from './config.ts';

export const LAUNCHD_LABEL = 'com.openscout.daemon';

export interface AutostartOptions {
  dataDir: string;
  port?: number | undefined;
  platform?: NodeJS.Platform | undefined;
  home?: string | undefined;
  /** Override for tests; defaults to the app package bin wrapper. */
  binPath?: string | undefined;
  nodePath?: string | undefined;
  workingDirectory?: string | undefined;
}

export function defaultBinPath(): string {
  return resolve(fileURLToPath(new URL('../bin/openscout.mjs', import.meta.url)));
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function launchdPlistPath(home: string = homedir()): string {
  return join(home, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
}

export function systemdUnitPath(home: string = homedir()): string {
  return join(home, '.config', 'systemd', 'user', 'openscout.service');
}

function serviceCommandArgs(options: AutostartOptions): string[] {
  const port = options.port ?? DEFAULT_PORT;
  const args = [
    options.nodePath ?? process.execPath,
    options.binPath ?? defaultBinPath(),
    'serve',
    '--no-open',
    '--data-dir',
    resolve(options.dataDir),
  ];
  if (port !== DEFAULT_PORT) {
    args.push('--port', String(port));
  }
  return args;
}

export function renderLaunchdPlist(options: AutostartOptions): string {
  const args = serviceCommandArgs(options)
    .map((arg) => `    <string>${escapeXml(arg)}</string>`)
    .join('\n');
  const workingDirectory = resolve(
    options.workingDirectory ?? findRepoRoot() ?? findRepoRoot(process.cwd()) ?? process.cwd(),
  );
  const logsDir = join(resolve(options.dataDir), 'logs');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(workingDirectory)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escapeXml(join(logsDir, 'daemon.out.log'))}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(join(logsDir, 'daemon.err.log'))}</string>
</dict>
</plist>
`;
}

export function renderSystemdUnit(options: AutostartOptions): string {
  const args = serviceCommandArgs(options)
    .map((arg) => (arg.includes(' ') ? `"${arg}"` : arg))
    .join(' ');
  const workingDirectory = resolve(
    options.workingDirectory ?? findRepoRoot() ?? findRepoRoot(process.cwd()) ?? process.cwd(),
  );
  return `[Unit]
Description=OpenScout local daemon
After=network.target

[Service]
Type=simple
WorkingDirectory=${workingDirectory}
ExecStart=${args}
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
`;
}

export function autostartFilePath(options: AutostartOptions): string {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  if (platform === 'darwin') return launchdPlistPath(home);
  if (platform === 'linux') return systemdUnitPath(home);
  throw new Error(`Autostart is not supported on ${platform}`);
}

/**
 * Enables or disables login autostart without disturbing a currently running
 * daemon process. Used by the running daemon's own UI/tray toggle.
 */
export async function setAutostartEnabled(
  options: AutostartOptions,
  enabled: boolean,
): Promise<string> {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  if (platform === 'darwin') {
    const plistPath = launchdPlistPath(home);
    if (enabled) {
      await mkdir(join(resolve(options.dataDir), 'logs'), { recursive: true });
      await mkdir(dirname(plistPath), { recursive: true });
      await writeFile(plistPath, renderLaunchdPlist(options), { mode: 0o644 });
    } else {
      await unlink(plistPath).catch(() => undefined);
    }
    return plistPath;
  }
  if (platform === 'linux') {
    const unitPath = systemdUnitPath(home);
    if (enabled) {
      await mkdir(dirname(unitPath), { recursive: true });
      await writeFile(unitPath, renderSystemdUnit(options), { mode: 0o644 });
      try {
        execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
        execFileSync('systemctl', ['--user', 'enable', 'openscout.service'], { stdio: 'ignore' });
      } catch {
        // systemd unavailable; unit file still records the preference.
      }
    } else {
      try {
        execFileSync('systemctl', ['--user', 'disable', 'openscout.service'], { stdio: 'ignore' });
      } catch {
        // Unit not enabled.
      }
      await unlink(unitPath).catch(() => undefined);
      try {
        execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
      } catch {
        // ignore
      }
    }
    return unitPath;
  }
  throw new Error(`Autostart is not supported on ${platform}`);
}

export async function isAutostartEnabled(options: AutostartOptions): Promise<boolean> {
  try {
    return existsSync(autostartFilePath(options));
  } catch {
    return false;
  }
}

export async function enableAutostart(options: AutostartOptions): Promise<string> {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  const logsDir = join(resolve(options.dataDir), 'logs');
  await mkdir(logsDir, { recursive: true });

  if (platform === 'darwin') {
    const plistPath = launchdPlistPath(home);
    await mkdir(dirname(plistPath), { recursive: true });
    await writeFile(plistPath, renderLaunchdPlist(options), { mode: 0o644 });
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
    const domain = `gui/${uid}`;
    try {
      execFileSync('launchctl', ['bootout', `${domain}/${LAUNCHD_LABEL}`], { stdio: 'ignore' });
    } catch {
      // Not loaded yet.
    }
    execFileSync('launchctl', ['bootstrap', domain, plistPath], { stdio: 'inherit' });
    execFileSync('launchctl', ['enable', `${domain}/${LAUNCHD_LABEL}`], { stdio: 'ignore' });
    return plistPath;
  }

  if (platform === 'linux') {
    const unitPath = systemdUnitPath(home);
    await mkdir(dirname(unitPath), { recursive: true });
    await writeFile(unitPath, renderSystemdUnit(options), { mode: 0o644 });
    execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'inherit' });
    execFileSync('systemctl', ['--user', 'enable', '--now', 'openscout.service'], {
      stdio: 'inherit',
    });
    return unitPath;
  }

  throw new Error(`Autostart is not supported on ${platform}`);
}

/** Stops the autostart-managed instance without removing the service definition. */
export async function stopAutostartRuntime(options: AutostartOptions): Promise<void> {
  const platform = options.platform ?? process.platform;
  if (platform === 'darwin') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
    try {
      execFileSync('launchctl', ['bootout', `gui/${uid}/${LAUNCHD_LABEL}`], { stdio: 'ignore' });
    } catch {
      // Service not loaded or already stopped.
    }
    return;
  }
  if (platform === 'linux') {
    try {
      execFileSync('systemctl', ['--user', 'stop', 'openscout.service'], { stdio: 'ignore' });
    } catch {
      // systemd unavailable or unit not running.
    }
  }
}

export async function disableAutostart(options: AutostartOptions): Promise<string> {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();

  if (platform === 'darwin') {
    const plistPath = launchdPlistPath(home);
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
    try {
      execFileSync('launchctl', ['bootout', `gui/${uid}/${LAUNCHD_LABEL}`], { stdio: 'ignore' });
    } catch {
      // Already unloaded or not running.
    }
    await unlink(plistPath).catch(() => undefined);
    return plistPath;
  }

  if (platform === 'linux') {
    const unitPath = systemdUnitPath(home);
    try {
      execFileSync('systemctl', ['--user', 'disable', '--now', 'openscout.service'], {
        stdio: 'ignore',
      });
    } catch {
      // Unit may not be loaded.
    }
    await unlink(unitPath).catch(() => undefined);
    try {
      execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
    } catch {
      // systemd unavailable; file removal is still complete.
    }
    return unitPath;
  }

  throw new Error(`Autostart is not supported on ${platform}`);
}

export async function readAutostartContent(options: AutostartOptions): Promise<string | undefined> {
  try {
    return await readFile(autostartFilePath(options), 'utf8');
  } catch {
    return undefined;
  }
}
