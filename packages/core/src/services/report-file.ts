import { lstat, realpath, unlink } from 'node:fs/promises';
import { basename, dirname, resolve, sep } from 'node:path';

/**
 * Report-file path safety.
 *
 * Exports are persisted with their absolute path in SQLite, so a stale or
 * tampered record could point anywhere on disk. These helpers accept a path
 * only when it stays inside the real reports directory after resolving
 * symlinks, and they never follow a symlink candidate. Deleting a symlink that
 * escapes the root could still surprise the user, so symlinks are rejected
 * outright.
 */

export type ReportFileErrorReason = 'unsafe_path' | 'not_found';

export class ReportFileError extends Error {
  constructor(
    readonly reason: ReportFileErrorReason,
    message: string,
  ) {
    super(message);
    this.name = 'ReportFileError';
  }
}

/** Lexical containment check on resolved paths; symlinks are not followed. */
export function isPathInside(root: string, candidate: string): boolean {
  const normalizedRoot = resolve(root);
  const normalizedCandidate = resolve(candidate);
  const prefix = normalizedRoot.endsWith(sep) ? normalizedRoot : `${normalizedRoot}${sep}`;
  return normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(prefix);
}

function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'
  );
}

/**
 * Resolves symlinks in the existing part of a path and re-attaches any missing
 * tail. This keeps containment checks meaningful for a reports root or report
 * file that does not exist yet, including platform roots such as macOS `/tmp`.
 */
async function realpathAllowMissing(target: string): Promise<string> {
  const missing: string[] = [];
  let current = resolve(target);

  for (;;) {
    try {
      const real = await realpath(current);
      return resolve(real, ...missing.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) {
        return resolve(target);
      }
      missing.push(basename(current));
      current = parent;
    }
  }
}

/** Resolves the real reports root, allowing it to be created later. */
async function realReportsRoot(root: string): Promise<string> {
  return realpathAllowMissing(root);
}

/**
 * Returns the lexical candidate path after proving it is safe:
 * it is inside the reports root, is not a symlink, and its real path (after
 * resolving every parent symlink) stays inside the real reports root. Missing
 * files are allowed so `reports.open` can report the platform's launch failure
 * instead of pretending a stale record is a security problem.
 */
export async function resolveSafeReportFile(root: string, filePath: string): Promise<string> {
  if (!isPathInside(root, filePath)) {
    throw new ReportFileError('unsafe_path', 'report file is outside the reports directory');
  }

  const candidate = resolve(filePath);
  const realRoot = await realReportsRoot(root);

  let stats;
  try {
    stats = await lstat(candidate);
  } catch (error) {
    if (!isMissingFileError(error)) {
      throw new ReportFileError('not_found', 'report file is unavailable');
    }
    // A missing file cannot be opened, but its existing ancestors still must
    // resolve inside the real root before the path is handed to the platform.
    const realCandidate = await realpathAllowMissing(candidate);
    if (!isPathInside(realRoot, realCandidate)) {
      throw new ReportFileError(
        'unsafe_path',
        'report file resolves outside the reports directory',
      );
    }
    return candidate;
  }

  if (stats.isSymbolicLink()) {
    throw new ReportFileError('unsafe_path', 'report file is a symlink');
  }

  let realCandidate: string;
  try {
    realCandidate = await realpath(candidate);
  } catch {
    throw new ReportFileError('not_found', 'report file is unavailable');
  }

  if (!isPathInside(realRoot, realCandidate)) {
    throw new ReportFileError('unsafe_path', 'report file resolves outside the reports directory');
  }

  // The lexical path is proven safe, so opening it preserves the path the
  // renderer already knows without exposing the resolved parent chain.
  return candidate;
}

export type DeleteReportFileStatus = 'deleted' | 'skipped' | 'failed';

/**
 * Deletes a report file and distinguishes a safe no-op from an unlink failure.
 *
 * `skipped` covers an absent/unsafe/symlinked path (nothing to remove or not
 * ours to touch); `failed` means the path was safe but the filesystem refused
 * the unlink, so the caller should keep the database row and retry later.
 */
export async function deleteReportFileDetailed(
  root: string,
  filePath: string,
): Promise<DeleteReportFileStatus> {
  let safePath: string;
  try {
    safePath = await resolveSafeReportFile(root, filePath);
  } catch {
    return 'skipped';
  }

  try {
    await unlink(safePath);
    return 'deleted';
  } catch (error) {
    return isMissingFileError(error) ? 'skipped' : 'failed';
  }
}

/**
 * Deletes a report file or refuses when the path is unsafe, absent or a
 * symlink. Returns `true` only when a regular file was removed.
 */
export async function deleteReportFile(root: string, filePath: string): Promise<boolean> {
  return (await deleteReportFileDetailed(root, filePath)) === 'deleted';
}

/**
 * Opens a report file through the injected platform port only after the same
 * safety checks. Unsafe paths throw `ReportFileError` so the IPC layer can
 * report `INVALID_INPUT` instead of handing the path to the host.
 */
export async function openReportFile(
  root: string,
  filePath: string,
  openPath: (filePath: string) => Promise<string>,
): Promise<boolean> {
  const safePath = await resolveSafeReportFile(root, filePath);
  return (await openPath(safePath)) === '';
}
