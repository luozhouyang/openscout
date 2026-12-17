import { describe, expect, it } from 'vitest';

import {
  autostartFilePath,
  launchdPlistPath,
  renderLaunchdPlist,
  renderSystemdUnit,
  systemdUnitPath,
} from '../src/autostart.ts';

describe('autostart rendering', () => {
  const options = {
    dataDir: '/tmp/openscout data',
    port: 47831,
    binPath: '/repo/apps/daemon/bin/openscout.mjs',
    nodePath: '/usr/bin/node',
    workingDirectory: '/repo',
  };

  it('renders a launchd plist with serve --no-open and quoting-safe XML', () => {
    const plist = renderLaunchdPlist(options);
    expect(plist).toContain('<string>com.openscout.daemon</string>');
    expect(plist).toContain('<string>serve</string>');
    expect(plist).toContain('<string>--no-open</string>');
    expect(plist).toContain('<string>/tmp/openscout data</string>');
    expect(plist).toContain('<key>RunAtLoad</key>');
    expect(plist).toContain('<key>KeepAlive</key>');
    expect(plist).toContain('<key>WorkingDirectory</key>');
    expect(() => renderLaunchdPlist({ ...options, dataDir: '/tmp/a&b<c>' })).not.toThrow();
    expect(renderLaunchdPlist({ ...options, dataDir: '/tmp/a&b' })).toContain('/tmp/a&amp;b');
  });

  it('adds --port only when it differs from the default', () => {
    const defaultPlist = renderLaunchdPlist(options);
    expect(defaultPlist).not.toContain('--port');
    const custom = renderLaunchdPlist({ ...options, port: 48000 });
    expect(custom).toContain('<string>--port</string>');
    expect(custom).toContain('<string>48000</string>');
  });

  it('renders a systemd user unit', () => {
    const unit = renderSystemdUnit(options);
    expect(unit).toContain(
      'ExecStart=/usr/bin/node /repo/apps/daemon/bin/openscout.mjs serve --no-open --data-dir "/tmp/openscout data"',
    );
    expect(unit).toContain('WantedBy=default.target');
    expect(unit).toContain('Restart=on-failure');
  });

  it('chooses platform-specific paths', () => {
    expect(autostartFilePath({ ...options, platform: 'darwin', home: '/Users/a' })).toBe(
      launchdPlistPath('/Users/a'),
    );
    expect(autostartFilePath({ ...options, platform: 'linux', home: '/home/a' })).toBe(
      systemdUnitPath('/home/a'),
    );
    expect(() => autostartFilePath({ ...options, platform: 'win32' })).toThrow();
  });
});
