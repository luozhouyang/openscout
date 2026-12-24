import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

import * as collectionMessages from './messages/collection';
import * as commonMessages from './messages/common';
import * as comparisonMessages from './messages/comparison';
import * as discoveryMessages from './messages/discovery';
import * as extensionMessages from './messages/extension';
import * as integrationsMessages from './messages/integrations';
import * as keywordsMessages from './messages/keywords';
import * as listingsMessages from './messages/listings';
import * as marketMessages from './messages/market';
import * as opsMessages from './messages/ops';
import * as opsAdsMessages from './messages/opsAds';
import * as opsLogisticsMessages from './messages/opsLogistics';
import * as opsOrdersMessages from './messages/opsOrders';
import * as opsProductsMessages from './messages/opsProducts';
import * as opsStoresMessages from './messages/opsStores';
import * as opsSuppliersMessages from './messages/opsSuppliers';
import * as productsMessages from './messages/products';
import * as profitMessages from './messages/profit';
import * as settingsMessages from './messages/settings';
import * as socialMessages from './messages/social';
import * as sourcingMessages from './messages/sourcing';
import * as trackingMessages from './messages/tracking';
import * as watchMessages from './messages/watch';

export type Locale = 'zh-CN' | 'en';

export const DEFAULT_LOCALE: Locale = 'zh-CN';
export const LOCALE_STORAGE_KEY = 'pi.locale';

export type MessageRecord = Record<string, string>;
export type TranslationParams = Record<string, string | number>;
export type TranslateFunction = (key: string, params?: TranslationParams) => string;

export interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: TranslateFunction;
}

interface NamespaceMessages {
  zh: MessageRecord;
  en: MessageRecord;
}

/**
 * Every namespace is merged under its file name, so `common.ts` exposes
 * `common.*` keys and feature namespaces can be edited independently.
 */
const NAMESPACES: Record<string, NamespaceMessages> = {
  common: commonMessages,
  collection: collectionMessages,
  comparison: comparisonMessages,
  discovery: discoveryMessages,
  extension: extensionMessages,
  integrations: integrationsMessages,
  keywords: keywordsMessages,
  market: marketMessages,
  ops: opsMessages,
  opsStores: opsStoresMessages,
  opsProducts: opsProductsMessages,
  opsOrders: opsOrdersMessages,
  opsSuppliers: opsSuppliersMessages,
  opsLogistics: opsLogisticsMessages,
  opsAds: opsAdsMessages,
  products: productsMessages,
  profit: profitMessages,
  sourcing: sourcingMessages,
  settings: settingsMessages,
  listings: listingsMessages,
  social: socialMessages,
  tracking: trackingMessages,
  watch: watchMessages,
};

function messagesFor(messages: NamespaceMessages, locale: Locale): MessageRecord {
  return locale === 'zh-CN' ? messages.zh : messages.en;
}

function buildCatalog(locale: Locale): MessageRecord {
  const catalog: MessageRecord = {};
  for (const [namespace, messages] of Object.entries(NAMESPACES)) {
    for (const [key, value] of Object.entries(messagesFor(messages, locale))) {
      catalog[`${namespace}.${key}`] = value;
    }
  }
  return catalog;
}

/** Merged locale catalogs. Feature agents never need to touch this file. */
export const MESSAGES: Record<Locale, MessageRecord> = {
  'zh-CN': buildCatalog('zh-CN'),
  en: buildCatalog('en'),
};

const INTERPOLATION_PATTERN = /\{(\w+)\}/g;

/**
 * Resolve a key in the requested locale, then fall back to the default locale,
 * then to the key itself. Missing params leave the `{placeholder}` intact.
 */
export function translate(locale: Locale, key: string, params?: TranslationParams): string {
  const template = MESSAGES[locale][key] ?? MESSAGES[DEFAULT_LOCALE][key] ?? key;
  if (params === undefined) {
    return template;
  }
  return template.replace(INTERPOLATION_PATTERN, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

export function isLocale(value: unknown): value is Locale {
  return value === 'zh-CN' || value === 'en';
}

/** Read the persisted locale, defaulting to Chinese when unset or unavailable. */
export function readStoredLocale(): Locale {
  if (typeof window === 'undefined') {
    return DEFAULT_LOCALE;
  }
  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (isLocale(stored)) {
      return stored;
    }
  } catch {
    // Storage may be unavailable in hardened contexts; keep the default.
  }
  return DEFAULT_LOCALE;
}

function persistLocale(locale: Locale): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Persisting is best effort; the in-memory locale still applies.
  }
}

/** Reflect the active locale on `<html lang>` for assistive technologies. */
export function applyLocaleToDocument(locale: Locale): void {
  if (typeof document === 'undefined') {
    return;
  }
  document.documentElement.lang = locale;
}

export const I18nContext = createContext<I18nContextValue | null>(null);

interface I18nProviderProps {
  children: ReactNode;
  /** Overrides storage lookup; useful for tests. */
  initialLocale?: Locale;
}

export function I18nProvider({ children, initialLocale }: I18nProviderProps) {
  const [locale, setLocaleState] = useState<Locale>(() => initialLocale ?? readStoredLocale());

  useEffect(() => {
    applyLocaleToDocument(locale);
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    persistLocale(next);
    applyLocaleToDocument(next);
    setLocaleState(next);
  }, []);

  const t = useMemo<TranslateFunction>(
    () => (key, params) => translate(locale, key, params),
    [locale],
  );

  const value = useMemo<I18nContextValue>(() => ({ locale, setLocale, t }), [locale, setLocale, t]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

const FALLBACK_CONTEXT: I18nContextValue = {
  locale: DEFAULT_LOCALE,
  setLocale: (next) => {
    persistLocale(next);
    applyLocaleToDocument(next);
  },
  t: (key, params) => translate(DEFAULT_LOCALE, key, params),
};

/**
 * Read the i18n context. Without a provider it returns the default locale, so
 * isolated component tests keep rendering Chinese shell copy.
 */
export function useI18n(): I18nContextValue {
  return useContext(I18nContext) ?? FALLBACK_CONTEXT;
}

export function useT(): TranslateFunction {
  return useI18n().t;
}
