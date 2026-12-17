import { Button } from '@openscout/ui/components/button';
import { Moon, Monitor, Sun } from 'lucide-react';

import { useT } from '../i18n';
import { cycleTheme, resolveTheme, useTheme } from '../stores/ui-store';

export function ThemeToggle() {
  const t = useT();
  const theme = useTheme();
  const resolved = resolveTheme(theme);
  const next = resolved === 'dark' ? 'light' : 'dark';
  const Icon = theme === 'system' ? Monitor : resolved === 'dark' ? Moon : Sun;

  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={t(next === 'dark' ? 'common.theme.switchToDark' : 'common.theme.switchToLight')}
      title={t('common.theme.tooltip', {
        theme: t(`common.theme.${theme}`),
        next: t(`common.theme.${next}`),
      })}
      onClick={cycleTheme}
    >
      <Icon aria-hidden="true" />
    </Button>
  );
}
