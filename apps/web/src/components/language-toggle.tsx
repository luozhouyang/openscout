import { Button } from '@openscout/ui/components/button';
import { cn } from '@openscout/ui/lib/utils';

import { useI18n, type Locale } from '../i18n';

const LOCALES: readonly { locale: Locale; labelKey: string }[] = [
  { locale: 'zh-CN', labelKey: 'common.language.zh' },
  { locale: 'en', labelKey: 'common.language.en' },
];

interface LanguageToggleProps {
  className?: string;
}

/** Header control that switches the UI between Chinese and English. */
export function LanguageToggle({ className }: LanguageToggleProps) {
  const { locale, setLocale, t } = useI18n();

  return (
    <div
      role="group"
      aria-label={t('common.language.label')}
      className={cn('flex items-center gap-0.5 rounded-lg border border-border p-0.5', className)}
    >
      {LOCALES.map((option) => {
        const active = option.locale === locale;
        return (
          <Button
            key={option.locale}
            type="button"
            variant={active ? 'secondary' : 'ghost'}
            size="xs"
            aria-pressed={active}
            aria-label={t(option.labelKey)}
            onClick={() => {
              setLocale(option.locale);
            }}
          >
            {t(option.labelKey)}
          </Button>
        );
      })}
    </div>
  );
}
