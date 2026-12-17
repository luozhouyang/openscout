import { SidebarInset, SidebarProvider } from '@openscout/ui/components/sidebar';
import { TooltipProvider } from '@openscout/ui/components/tooltip';
import { useEffect, useLayoutEffect, type ReactNode } from 'react';

import { AppSidebar, findNavItem } from '../components/app-sidebar';
import { AppTitlebar } from '../components/app-titlebar';
import { PairingApprovalDialog } from '../features/extension/pairing-approval-dialog';
import { useT } from '../i18n';
import { applyTheme, useTheme } from '../stores/ui-store';

interface RootLayoutProps {
  path: string;
  children: ReactNode;
}

/**
 * Application shell: window title bar, sidebar navigation and the routed
 * content area. Theme preference is read from `localStorage.pi-theme` and
 * defaults to the OS setting; the `.dark` class is toggled on `<html>`.
 */
export function RootLayout({ path, children }: RootLayoutProps) {
  const t = useT();
  const theme = useTheme();
  const current = findNavItem(path);
  const title = current === undefined ? t('common.app.title') : t(current.title);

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
      {/* Constrain the shell to the viewport so the title bar stays put and
          PageShell owns vertical scrolling, instead of the window scrolling. */}
      <SidebarProvider className="h-svh flex-col overflow-hidden">
        <AppTitlebar title={title} />
        <div className="flex min-h-0 flex-1">
          <AppSidebar path={path} />
          <SidebarInset className="min-h-0">
            <div className="flex min-h-0 flex-1 flex-col">{children}</div>
          </SidebarInset>
        </div>
      </SidebarProvider>
    </TooltipProvider>
  );
}
