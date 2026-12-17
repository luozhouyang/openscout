import { Button } from '@openscout/ui/components/button';
import { Separator } from '@openscout/ui/components/separator';
import { SidebarTrigger } from '@openscout/ui/components/sidebar';
import { Events, Window as WailsWindow } from '@wailsio/runtime';
import { Copy, Minus, Square, X } from 'lucide-react';
import { useEffect, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react';

import { UpdateTitlebarButton } from '../features/updates/update-titlebar-button';
import { useT } from '../i18n';
import { detectPlatform, type DesktopPlatform } from '../lib/platform';
import { LanguageToggle } from './language-toggle';
import { ThemeToggle } from './theme-toggle';

type WailsStyle = CSSProperties & {
  '--wails-draggable'?: 'drag' | 'no-drag';
  '--wails-non-client-region'?: 'caption' | 'minimize' | 'maximize' | 'close';
};

const DRAG_STYLE: WailsStyle = { '--wails-draggable': 'drag' };
const NO_DRAG_STYLE: WailsStyle = { '--wails-draggable': 'no-drag' };

function windowControlStyle(
  platform: 'windows' | 'linux',
  kind: 'minimize' | 'maximize' | 'close',
): WailsStyle {
  const style: WailsStyle = { '--wails-draggable': 'no-drag' };
  if (platform === 'windows') {
    style['--wails-non-client-region'] = kind;
  }
  return style;
}

function WindowControls({ platform }: { platform: 'windows' | 'linux' }) {
  const t = useT();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let active = true;
    void WailsWindow.IsMaximised()
      .then((value) => {
        if (active) {
          setMaximized(Boolean(value));
        }
      })
      .catch(() => {});
    const offMaximize = Events.On('common:WindowMaximise', () => setMaximized(true));
    const offUnmaximize = Events.On('common:WindowUnMaximise', () => setMaximized(false));
    const offRestore = Events.On('common:WindowRestore', () => setMaximized(false));
    return () => {
      active = false;
      offMaximize();
      offUnmaximize();
      offRestore();
    };
  }, [platform]);

  const maximizeLabel = t(
    maximized ? 'common.window.restore' : 'common.window.maximize',
  );

  return (
    <div className="flex h-full items-center">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="h-full w-10 rounded-none"
        style={windowControlStyle(platform, 'minimize')}
        aria-label={t('common.window.minimize')}
        title={t('common.window.minimize')}
        onClick={() => void WailsWindow.Minimise().catch(() => {})}
      >
        <Minus className="size-4" aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="h-full w-10 rounded-none"
        style={windowControlStyle(platform, 'maximize')}
        aria-label={maximizeLabel}
        title={maximizeLabel}
        onClick={() => void WailsWindow.ToggleMaximise().catch(() => {})}
      >
        {maximized ? (
          <Copy className="size-3.5" aria-hidden="true" />
        ) : (
          <Square className="size-3.5" aria-hidden="true" />
        )}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="h-full w-10 rounded-none hover:bg-destructive hover:text-white"
        style={windowControlStyle(platform, 'close')}
        aria-label={t('common.window.close')}
        title={t('common.window.close')}
        onClick={() => void WailsWindow.Close().catch(() => {})}
      >
        <X className="size-4" aria-hidden="true" />
      </Button>
    </div>
  );
}

export interface AppTitlebarProps {
  title: string;
  platform?: DesktopPlatform;
}

export function AppTitlebar({ title, platform = detectPlatform() }: AppTitlebarProps) {
  const t = useT();
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    if (platform !== 'macos') {
      return;
    }
    let active = true;
    void WailsWindow.IsFullscreen()
      .then((value) => {
        if (active) {
          setFullscreen(Boolean(value));
        }
      })
      .catch(() => {});
    const offFullscreen = Events.On('common:WindowFullscreen', () => setFullscreen(true));
    const offUnfullscreen = Events.On('common:WindowUnFullscreen', () => setFullscreen(false));
    return () => {
      active = false;
      offFullscreen();
      offUnfullscreen();
    };
  }, [platform]);

  const isMac = platform === 'macos';
  const showWindowControls = platform === 'windows' || platform === 'linux';

  const handleDoubleClick = (event: ReactMouseEvent<HTMLElement>): void => {
    if (platform !== 'linux') {
      return;
    }
    if (
      event.target instanceof Element &&
      event.target.closest('button, a, input, textarea, select, [role="dialog"]') !== null
    ) {
      return;
    }
    void WailsWindow.ToggleMaximise().catch(() => {});
  };

  const headerStyle: WailsStyle = {
    ...DRAG_STYLE,
    paddingLeft: isMac && !fullscreen ? 84 : 8,
  };
  const dragRegionStyle: WailsStyle =
    platform === 'windows'
      ? { ...DRAG_STYLE, '--wails-non-client-region': 'caption' }
      : DRAG_STYLE;

  return (
    <header
      role="banner"
      data-platform={platform}
      style={headerStyle}
      onDoubleClick={handleDoubleClick}
      className="flex h-[var(--app-titlebar-height)] shrink-0 select-none items-center gap-2 border-b border-border bg-background pr-2"
    >
      <div className="flex min-w-0 items-center gap-1">
        <div style={NO_DRAG_STYLE}>
          <SidebarTrigger aria-label={t('common.sidebar.toggle')} />
        </div>
        <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-4" />
        <span
          className="truncate text-sm font-medium text-foreground"
          style={
            platform === 'windows'
              ? ({ '--wails-non-client-region': 'caption' } as WailsStyle)
              : undefined
          }
        >
          {title}
        </span>
      </div>
      <div
        data-slot="titlebar-drag-region"
        aria-hidden="true"
        className="h-full min-w-0 flex-1"
        style={dragRegionStyle}
      />
      <div className="flex h-full items-center gap-1" style={NO_DRAG_STYLE}>
        <LanguageToggle />
        <ThemeToggle />
        <UpdateTitlebarButton />
        {showWindowControls ? <WindowControls platform={platform} /> : null}
      </div>
    </header>
  );
}
