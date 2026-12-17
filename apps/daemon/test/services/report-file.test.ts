import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  deleteReportFile,
  isPathInside,
  openReportFile,
  ReportFileError,
  resolveSafeReportFile,
} from '@openscout/core';

let root: string;
let outside: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'report-file-root-'));
  outside = await mkdtemp(join(tmpdir(), 'report-file-outside-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe('isPathInside', () => {
  it('accepts the root and descendants but rejects siblings and prefixes', () => {
    expect(isPathInside('/reports', '/reports')).toBe(true);
    expect(isPathInside('/reports', '/reports/a.md')).toBe(true);
    expect(isPathInside('/reports', '/reports-nested/a.md')).toBe(false);
    expect(isPathInside('/reports', '/reports/../secret.md')).toBe(false);
    expect(isPathInside('/reports', '/etc/passwd')).toBe(false);
  });
});

describe('resolveSafeReportFile', () => {
  it('returns the lexical path for a regular file inside the root', async () => {
    const filePath = join(root, 'report.md');
    await writeFile(filePath, '# report', 'utf8');

    await expect(resolveSafeReportFile(root, filePath)).resolves.toBe(filePath);
  });

  it('rejects a path outside the root', async () => {
    const filePath = join(outside, 'secret.md');
    await writeFile(filePath, 'secret', 'utf8');

    await expect(resolveSafeReportFile(root, filePath)).rejects.toMatchObject({
      reason: 'unsafe_path',
    });
  });

  it('rejects a symlink even when its target is inside the root', async () => {
    const target = join(root, 'target.md');
    const link = join(root, 'link.md');
    await writeFile(target, 'target', 'utf8');
    await symlink(target, link);

    await expect(resolveSafeReportFile(root, link)).rejects.toMatchObject({
      reason: 'unsafe_path',
    });
  });

  it('rejects a candidate whose parent resolves outside the root', async () => {
    const escapedDir = join(root, 'escaped');
    await symlink(outside, escapedDir, 'dir');
    const filePath = join(escapedDir, 'secret.md');
    await writeFile(join(outside, 'secret.md'), 'secret', 'utf8');

    await expect(resolveSafeReportFile(root, filePath)).rejects.toMatchObject({
      reason: 'unsafe_path',
    });
  });

  it('accepts a missing file when its existing ancestors stay inside the root', async () => {
    const filePath = join(root, 'missing.md');

    await expect(resolveSafeReportFile(root, filePath)).resolves.toBe(filePath);
  });

  it('rejects a missing file whose existing parent escapes the root', async () => {
    const escapedDir = join(root, 'escaped');
    await symlink(outside, escapedDir, 'dir');

    await expect(resolveSafeReportFile(root, join(escapedDir, 'missing.md'))).rejects.toMatchObject(
      {
        reason: 'unsafe_path',
      },
    );
  });
});

describe('deleteReportFile', () => {
  it('removes a regular file inside the root', async () => {
    const filePath = join(root, 'report.md');
    await writeFile(filePath, '# report', 'utf8');

    await expect(deleteReportFile(root, filePath)).resolves.toBe(true);
    await expect(readFile(filePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('leaves a file outside the root untouched', async () => {
    const filePath = join(outside, 'secret.md');
    await writeFile(filePath, 'secret', 'utf8');

    await expect(deleteReportFile(root, filePath)).resolves.toBe(false);
    await expect(readFile(filePath, 'utf8')).resolves.toBe('secret');
  });

  it('does not follow a symlink out of the root, leaving both link and target', async () => {
    const secret = join(outside, 'secret.md');
    const link = join(root, 'link.md');
    await writeFile(secret, 'secret', 'utf8');
    await symlink(secret, link);

    await expect(deleteReportFile(root, link)).resolves.toBe(false);
    await expect(readFile(secret, 'utf8')).resolves.toBe('secret');
    // The link itself survives too: symlink records are rejected outright.
    await expect(readFile(link, 'utf8')).resolves.toBe('secret');
  });

  it('refuses a path through a symlinked parent that escapes the root', async () => {
    const escapedDir = join(root, 'escaped');
    const secret = join(outside, 'secret.md');
    await symlink(outside, escapedDir, 'dir');
    await writeFile(secret, 'secret', 'utf8');

    await expect(deleteReportFile(root, join(escapedDir, 'secret.md'))).resolves.toBe(false);
    await expect(readFile(secret, 'utf8')).resolves.toBe('secret');
  });

  it('is idempotent for a missing file', async () => {
    await expect(deleteReportFile(root, join(root, 'missing.md'))).resolves.toBe(false);
  });

  it('does not allow deleting the reports directory itself', async () => {
    await expect(deleteReportFile(root, root)).resolves.toBe(false);
    expect((await stat(root)).isDirectory()).toBe(true);
  });
});

describe('openReportFile', () => {
  it('opens only a safe regular file through the injected port', async () => {
    const filePath = join(root, 'report.md');
    await writeFile(filePath, '# report', 'utf8');
    const openPath = vi.fn(async () => '');

    await expect(openReportFile(root, filePath, openPath)).resolves.toBe(true);
    expect(openPath).toHaveBeenCalledWith(filePath);
  });

  it('reports a platform launch failure as false', async () => {
    const filePath = join(root, 'report.md');
    await writeFile(filePath, '# report', 'utf8');

    await expect(openReportFile(root, filePath, async () => 'no handler')).resolves.toBe(false);
  });

  it('never hands an outside path or a symlink to the port', async () => {
    const secret = join(outside, 'secret.md');
    const link = join(root, 'link.md');
    await writeFile(secret, 'secret', 'utf8');
    await symlink(secret, link);
    const openPath = vi.fn(async () => '');

    await expect(openReportFile(root, secret, openPath)).rejects.toBeInstanceOf(ReportFileError);
    await expect(openReportFile(root, link, openPath)).rejects.toMatchObject({
      reason: 'unsafe_path',
    });
    expect(openPath).not.toHaveBeenCalled();
  });

  it('lets the platform report a missing but safe path', async () => {
    const filePath = join(root, 'missing.md');
    const openPath = vi.fn(async () => '');

    await expect(openReportFile(root, filePath, openPath)).resolves.toBe(true);
    expect(openPath).toHaveBeenCalledWith(filePath);
  });
});
