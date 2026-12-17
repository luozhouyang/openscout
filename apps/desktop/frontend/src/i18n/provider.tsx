/**
 * Provider entry point. The implementation lives in `./index.tsx` next to the
 * merged message catalog so provider and hooks share one module instance.
 */
export { I18nProvider, I18nContext, DEFAULT_LOCALE, LOCALE_STORAGE_KEY } from './index';
export type { I18nContextValue, Locale } from './index';
