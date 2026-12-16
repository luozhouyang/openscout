import { describe, expect, it } from 'vitest';

import { IpcMap } from './api.ts';
import { IpcEventMap } from './events.ts';
import { UpdateStatusSchema } from './update.ts';

const BASE = {
  state: 'idle',
  currentVersion: '0.1.0',
  installable: false,
  channel: 'stable',
} as const;

describe('UpdateStatusSchema', () => {
  it('accepts a minimal idle snapshot', () => {
    expect(UpdateStatusSchema.parse(BASE)).toEqual(BASE);
  });

  it('accepts a downloaded snapshot with progress and notes', () => {
    const status = {
      state: 'downloaded',
      currentVersion: '0.1.0',
      availableVersion: '0.2.0',
      releaseUrl: 'https://github.com/luozhouyang/openscout/releases/tag/v0.2.0',
      releaseNotes: 'Fixed collection retries.',
      progress: { percent: 100, transferred: 200, total: 200, bytesPerSecond: 0 },
      checkedAt: '2026-12-09T00:00:00.000Z',
      installable: true,
      channel: 'stable',
    };
    expect(UpdateStatusSchema.parse(status)).toEqual(status);
  });

  it('rejects out-of-range progress, oversized notes and unknown states', () => {
    expect(() =>
      UpdateStatusSchema.parse({
        ...BASE,
        progress: { percent: 101, transferred: 0, total: 0, bytesPerSecond: 0 },
      }),
    ).toThrow();
    expect(() => UpdateStatusSchema.parse({ ...BASE, releaseNotes: 'x'.repeat(4001) })).toThrow();
    expect(() => UpdateStatusSchema.parse({ ...BASE, state: 'installing' })).toThrow();
  });

  it('rejects a non-URL release page', () => {
    expect(() => UpdateStatusSchema.parse({ ...BASE, releaseUrl: 'not a url' })).toThrow();
  });
});

describe('update IPC surface', () => {
  it('registers every update channel', () => {
    expect(Object.keys(IpcMap)).toEqual(
      expect.arrayContaining([
        'update.getStatus',
        'update.check',
        'update.install',
        'update.openReleasePage',
        'extension.openStorePage',
      ]),
    );
  });

  it('registers the status event', () => {
    expect(IpcEventMap['update.statusChanged']).toBe(UpdateStatusSchema);
  });
});
