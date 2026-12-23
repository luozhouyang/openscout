#!/usr/bin/env node
// Preflight for desktop dev/build.
//
// 1. pnpm 12's self-managed installation can leave a shebang-less wrapper when
//    pnpm's own postinstall was skipped. Shells fall back to /bin/sh, but
//    wails3's embedded task runner executes commands via Go and fails with
//    ENOEXEC. Run pnpm's install.js to place the native binary.
// 2. On Linux with unprivileged user namespaces restricted (Ubuntu 24.04's
//    default AppArmor policy), WebKitGTK's bubblewrap sandbox cannot start.
//    Warn when the openscout userns profile is not active.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const checkAppArmor = new Set(process.argv.slice(2)).has('--check-apparmor');

function isDirectlyExecutable(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const header = Buffer.alloc(4);
    const read = fs.readSync(fd, header, 0, 4, 0);
    const bytes = header.subarray(0, read);
    if (bytes.length >= 2 && bytes[0] === 0x23 && bytes[1] === 0x21) {
      return true; // #! script
    }
    if (bytes.length >= 4) {
      const magic = bytes.readUInt32BE(0);
      const binaries = new Set([
        0x7f454c46, // ELF
        0xfeedface, // Mach-O 32-bit / 64-bit variants
        0xcefaedfe,
        0xfeedfacf,
        0xcffaedfe,
        0xcafebabe, // Mach-O universal binary
        0xbebafeca,
        0xcafebabf,
        0xbfbafeca,
      ]);
      if (binaries.has(magic)) return true;
    }
    return bytes.length >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a; // PE/COFF
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function ensurePnpmWrapper() {
  if (process.platform === 'win32') return;

  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, 'pnpm');
    let stat;
    try {
      stat = fs.statSync(candidate);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;

    let realPath;
    try {
      realPath = fs.realpathSync(candidate);
    } catch {
      continue;
    }
    if (isDirectlyExecutable(realPath)) return;

    const wrapperDir = path.dirname(realPath);
    const installScript = path.join(wrapperDir, 'install.js');
    if (!fs.existsSync(installScript)) {
      console.error(
        `[openscout] pnpm at ${candidate} is not directly executable ` +
          '(no #! shebang or binary header), and no pnpm install.js was found next to it.',
      );
      process.exit(1);
    }

    console.log(`[openscout] Repairing pnpm launcher at ${realPath} via its install.js ...`);
    const result = spawnSync(process.execPath, [installScript], {
      cwd: wrapperDir,
      stdio: 'inherit',
    });
    if (result.status !== 0 || !isDirectlyExecutable(realPath)) {
      console.error(
        `[openscout] Failed to repair pnpm launcher at ${realPath}. ` +
          'Reinstall pnpm or disable managed package manager versions.',
      );
      process.exit(1);
    }
    console.log('[openscout] pnpm launcher repaired.');
    return;
  }
}

function checkLinuxAppArmor() {
  if (process.platform !== 'linux') return;
  if (process.env.WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS === '1') return;

  let restricted = false;
  try {
    restricted =
      fs.readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').trim() ===
      '1';
  } catch {
    return;
  }
  if (!restricted) return;

  const probe = spawnSync('aa-exec', ['-p', 'openscout', '--', 'unshare', '-Ur', 'true'], {
    stdio: 'ignore',
  });
  if (probe.status === 0) return;

  console.warn(
    '[openscout] Linux WebKitGTK sandbox preflight failed: AppArmor restricts unprivileged user namespaces ' +
      'and the openscout profile is not active.\n' +
      '[openscout] Run once (requires sudo): pnpm setup:linux-apparmor\n' +
      '[openscout] Temporary alternative: WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1 pnpm dev',
  );
}

ensurePnpmWrapper();
if (checkAppArmor) checkLinuxAppArmor();
