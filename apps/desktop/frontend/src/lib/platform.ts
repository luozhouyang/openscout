import { System } from '@wailsio/runtime';

export type DesktopPlatform = 'macos' | 'windows' | 'linux' | 'web';

export function detectPlatform(): DesktopPlatform {
  try {
    if (System.IsMac()) {
      return 'macos';
    }
    if (System.IsWindows()) {
      return 'windows';
    }
    if (System.IsLinux()) {
      return 'linux';
    }
  } catch {
    return 'web';
  }
  return 'web';
}
