import type { ExtensionStatus } from '@product-scout/contracts';

export type ExtensionState = 'loading' | 'connected' | 'pending' | 'pairedOffline' | 'notPaired';

/**
 * Map the channel status to copy that matches what the contract actually
 * reports: `installed` means "paired" (the pre-WebSocket field name), so the UI
 * never claims whether the browser has the extension installed.
 */
export function extensionState(status: ExtensionStatus | undefined): ExtensionState {
  if (status === undefined) {
    return 'loading';
  }
  if (status.connected) {
    return 'connected';
  }
  if (status.auth === 'pending') {
    return 'pending';
  }
  return status.installed ? 'pairedOffline' : 'notPaired';
}
