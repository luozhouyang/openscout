/**
 * Helpers for detecting the Wails desktop runtime and opening URLs from the
 * renderer. Detection is intentionally self-contained so callers can use it
 * without importing @wailsio/runtime (which keeps browser/test bundles quiet).
 */
interface WailsRuntimeWindow {
  _wails?: {
    environment?: unknown;
    flags?: unknown;
    invoke?: unknown;
    dispatchWailsEvent?: unknown;
  };
  wails?: {
    invoke?: unknown;
    invokeAsync?: unknown;
  };
  chrome?: {
    webview?: {
      postMessage?: unknown;
    };
  };
  webkit?: {
    messageHandlers?: {
      external?: {
        postMessage?: unknown;
      };
    };
  };
}

/**
 * Returns true when the renderer is running inside a Wails desktop webview.
 * Wails may inject window._wails after navigation finishes, so this should be
 * called lazily (at operation/subscription time) rather than cached at import.
 */
export function isWailsDesktopRuntime(target?: unknown): boolean {
  const candidate =
    target ?? (typeof window === 'undefined' ? undefined : (window as unknown));
  if (typeof candidate !== 'object' || candidate === null) {
    return false;
  }
  const win = candidate as WailsRuntimeWindow;
  if (win._wails !== undefined && win._wails !== null) {
    return true;
  }
  if (win.wails !== undefined && win.wails !== null) {
    return true;
  }
  if (typeof win.chrome?.webview?.postMessage === 'function') {
    return true;
  }
  if (typeof win.webkit?.messageHandlers?.external?.postMessage === 'function') {
    return true;
  }
  return false;
}

export function defaultOpenWindow(url: string): void {
  if (typeof window === 'undefined' || typeof window.open !== 'function') {
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}
