import { PAGE_DRIVERS } from '../../src/platforms/page-drivers.ts';
import type { PageContext, PlatformAdapter } from '@product-scout/contracts';

const amazonAdapter = PAGE_DRIVERS.get('amazon');
const etsyAdapter = PAGE_DRIVERS.get('etsy');
const temuAdapter = PAGE_DRIVERS.get('temu');

/**
 * Keeps the platform adapters the extension can drive.
 *
 * The registry only holds adapters; extraction itself lives in each adapter so
 * `background` and `content` never branch on a platform name.
 */
export class AdapterRegistry {
  private readonly adapters = new Map<string, PlatformAdapter>();

  register(adapter: PlatformAdapter): void {
    this.adapters.set(adapter.platform, adapter);
  }

  unregister(platform: string): void {
    this.adapters.delete(platform);
  }

  get(platform: string): PlatformAdapter | undefined {
    return this.adapters.get(platform);
  }

  require(platform: string): PlatformAdapter {
    const adapter = this.adapters.get(platform);
    if (adapter === undefined) {
      throw new Error(`No adapter registered for platform "${platform}"`);
    }
    return adapter;
  }

  list(): PlatformAdapter[] {
    return [...this.adapters.values()];
  }

  /**
   * Returns the adapter that recognizes `url` or an explicit block page.
   *
   * A blocked page has no collectable `pageType`, but the adapter's page
   * context carries `blocked` only after the adapter has verified the host.
   * Keeping that detection is what lets the content runtime, probe and pacing
   * report CAPTCHA/FORBIDDEN/RATE_LIMITED instead of an unsupported page.
   * Adapters are inspected in registration order, so when two platforms share
   * a host the first registration wins deterministically.
   */
  detect(
    url: string,
    document: Document,
  ): { adapter: PlatformAdapter; page: PageContext } | undefined {
    for (const adapter of this.adapters.values()) {
      const page = adapter.detectPage(url, document);
      if (page.pageType !== 'unknown' || page.blocked !== undefined) {
        return { adapter, page };
      }
    }
    return undefined;
  }

  /** Resolves the adapter that can collect `url`, or `undefined` when none can. */
  resolve(url: string, document: Document): PlatformAdapter | undefined {
    return this.detect(url, document)?.adapter;
  }
}

export const adapterRegistry = new AdapterRegistry();

/** Registers the adapters shipped with the extension. */
export function registerBuiltInAdapters(): void {
  for (const adapter of [etsyAdapter, temuAdapter, amazonAdapter]) {
    if (adapter !== undefined) adapterRegistry.register(adapter);
  }
}

registerBuiltInAdapters();
