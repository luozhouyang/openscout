export interface ContentSecurityPolicyOptions {
  devServerUrl?: string | undefined;
  /** Extra origins allowed for fetch/WebSocket connections (e.g. daemon WS origin). */
  connectOrigins?: readonly string[] | undefined;
}

/**
 * Builds the renderer CSP. Development keeps the Vite HMR websocket and the
 * React Refresh inline/eval transforms working; production stays strict.
 */
export function buildContentSecurityPolicy({
  devServerUrl,
  connectOrigins,
}: ContentSecurityPolicyOptions = {}): string {
  const isDevelopment = Boolean(devServerUrl);
  const connectSources = ["'self'"];
  if (isDevelopment) {
    const origin = new URL(devServerUrl as string).origin;
    connectSources.push(origin, origin.replace(/^http/, 'ws'));
  }
  for (const origin of connectOrigins ?? []) {
    connectSources.push(origin);
  }

  const scriptSources = ["'self'"];
  if (isDevelopment) {
    // Vite injects the React Refresh preamble inline during development.
    scriptSources.push("'unsafe-inline'", "'unsafe-eval'");
  }

  return [
    "default-src 'self'",
    `script-src ${scriptSources.join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    // Marketplace thumbnails are hosted on the platform CDNs. Only images
    // are widened to HTTPS; scripts and frames stay locked to the app.
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src ${connectSources.join(' ')}`,
    "media-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export const productionContentSecurityPolicy = buildContentSecurityPolicy();
