import { Button } from '@product-scout/ui/components/button';
import { Separator } from '@product-scout/ui/components/separator';
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from '@product-scout/ui/components/sidebar';
import { TooltipProvider } from '@product-scout/ui/components/tooltip';
import { Moon, Monitor, Sun } from 'lucide-react';
import { useEffect, useLayoutEffect, type ReactNode } from 'react';

import { AppSidebar, findNavItem } from '../components/app-sidebar';
import { LanguageToggle } from '../components/language-toggle';
import { PairingApprovalDialog } from '../features/extension/pairing-approval-dialog';
import { UpdateBanner } from '../features/updates/update-banner';
import { useT } from '../i18n';
import { applyTheme, cycleTheme, resolveTheme, useTheme } from '../stores/ui-store';

function ThemeToggle() {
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

interface RootLayoutProps {
  path: string;
  children: ReactNode;
}

/**
 * Application shell: sidebar navigation, top bar and the routed content area.
 * Theme preference is read from `localStorage.pi-theme` and defaults to the OS
 * setting; the `.dark` class is toggled on `<html>`.
 */
export function RootLayout({ path, children }: RootLayoutProps) {
  const t = useT();
  const theme = useTheme();
  const current = findNavItem(path);

  useLayoutEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (theme !== 'system' || typeof window.matchMedia !== 'function') {
      return;
    }
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      applyTheme('system');
    };
    media.addEventListener?.('change', onChange);
    return () => {
      media.removeEventListener?.('change', onChange);
    };
  }, [theme]);

  return (
    <TooltipProvider>
      <PairingApprovalDialog />
      {/* Constrain the shell to the viewport so the top bar stays put and
          PageShell owns vertical scrolling, instead of the window scrolling. */}
      <SidebarProvider className="h-svh overflow-hidden">
        <AppSidebar path={path} />
        <SidebarInset className="min-h-0">
          <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-4">
            <SidebarTrigger aria-label={t('common.sidebar.toggle')} />
            <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-4" />
            <span className="truncate text-sm font-medium text-foreground">
              {current === undefined ? t('common.app.title') : t(current.title)}
            </span>
            <div className="ml-auto flex items-center gap-1">
              <LanguageToggle />
              <ThemeToggle />
            </div>
          </header>
          <UpdateBanner />
          <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
}
