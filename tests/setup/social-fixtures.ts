import {
  CAPTURED_FIXTURES_DIR,
  loadCapturedFixture,
  loadCapturedFixtures,
  type FixtureKind,
  type LoadedCapturedFixture,
  type SocialPlatform,
} from '../../tools/social-capture/manifest.ts';

/**
 * Test-only loader for committed, sanitized social responses.
 *
 * Thin wrapper over `tools/social-capture/manifest.ts`: every load validates
 * the platform manifest first, so a stale SHA-256, byte length or an absolute
 * path in a fixture fails the test instead of replaying tampered data. The
 * suite never touches the network.
 */

export type SocialFixture<T = unknown> = LoadedCapturedFixture<T>;

/** Loads one fixture by name (e.g. `search`) after validating its manifest. */
export function loadSocialFixture<T = unknown>(
  platform: SocialPlatform,
  name: string,
  rootDir: string = CAPTURED_FIXTURES_DIR,
): Promise<SocialFixture<T>> {
  return loadCapturedFixture<T>(platform, name, rootDir);
}

/** Loads every fixture for a platform, optionally filtered by kind. */
export function loadSocialFixtures<T = unknown>(
  platform: SocialPlatform,
  kind?: FixtureKind,
  rootDir: string = CAPTURED_FIXTURES_DIR,
): Promise<SocialFixture<T>[]> {
  return loadCapturedFixtures<T>(platform, kind, rootDir);
}
