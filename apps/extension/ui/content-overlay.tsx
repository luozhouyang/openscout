import { useEffect, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { Badge } from '@product-scout/ui/components/badge';
import { Button } from '@product-scout/ui/components/button';
import { Card, CardContent, CardHeader, CardTitle } from '@product-scout/ui/components/card';
import { Progress } from '@product-scout/ui/components/progress';
import { cn } from '@product-scout/ui/lib/utils';

import { useExtensionI18n, type Translate } from '../src/i18n';

export type OverlayStatus = 'idle' | 'collecting' | 'paused' | 'error' | 'completed';

export interface OverlayState {
  status: OverlayStatus;
  platform?: string | undefined;
  pageType?: string | undefined;
  action?: string | undefined;
  collectedCount: number;
  warningCount: number;
  /** 0–1 when the task reports a ratio; omitted for an indeterminate bar. */
  progress?: number | undefined;
  message?: string | undefined;
  errorCode?: string | undefined;
  /** True while the user-assisted capture session is recording. */
  captureActive?: boolean | undefined;
  /** Records accumulated by the current session. */
  sessionCount?: number | undefined;
}

export interface OverlayActions {
  onPause?: (() => void) | undefined;
  onResume?: (() => void) | undefined;
  onCancel?: (() => void) | undefined;
  onOpenDesktop?: (() => void) | undefined;
  onViewResults?: (() => void) | undefined;
  onStartCapture?: (() => void) | undefined;
  onStopCapture?: (() => void) | undefined;
}

export interface OverlayOptions extends OverlayActions {
  initial?: Partial<OverlayState> | undefined;
}

export interface OverlayController {
  element: HTMLElement;
  update(patch: Partial<OverlayState>): void;
  setMessage(message: string): void;
  setStatus(status: OverlayStatus): void;
  destroy(): void;
}

const STATUS_LABEL_KEY: Record<OverlayStatus, string> = {
  idle: 'overlay.statusIdle',
  collecting: 'overlay.statusCollecting',
  paused: 'overlay.statusPaused',
  error: 'overlay.statusError',
  completed: 'overlay.statusCompleted',
};

const STATUS_DOT: Record<OverlayStatus, string> = {
  idle: 'bg-muted-foreground',
  collecting: 'bg-emerald-500',
  paused: 'bg-amber-500',
  error: 'bg-destructive',
  completed: 'bg-sky-500',
};

const STATUS_BADGE: Record<OverlayStatus, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  idle: 'secondary',
  collecting: 'default',
  paused: 'outline',
  error: 'destructive',
  completed: 'secondary',
};

const ACTION_LABEL_KEY: Record<string, string> = {
  search: 'overlay.actionSearch',
  listing_detail: 'overlay.actionListingDetail',
  seller_detail: 'overlay.actionSellerDetail',
  reviews: 'overlay.actionReviews',
};

const DEFAULT_STATE: OverlayState = {
  status: 'idle',
  collectedCount: 0,
  warningCount: 0,
};

function resolveActionLabel(action: string | undefined, t: Translate): string | undefined {
  if (action === undefined) {
    return undefined;
  }
  const key = ACTION_LABEL_KEY[action];
  return key === undefined ? action : t(key);
}

interface ContentOverlayProps {
  state: OverlayState;
  actions: OverlayActions;
}

function ContentOverlay({ state, actions }: ContentOverlayProps) {
  const { t } = useExtensionI18n();
  const [minimized, setMinimized] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const terminal = state.status === 'completed' || state.status === 'error';
  const statusLabel = t(STATUS_LABEL_KEY[state.status]);
  const actionLabel = resolveActionLabel(state.action, t);

  // Finished or failed work collapses to a compact row while keeping a way
  // back to the details. If focus is inside the panel, stay expanded so
  // auto-collapse cannot drop focus to <body>.
  useEffect(() => {
    if (!terminal) {
      return;
    }
    const card = cardRef.current;
    if (card !== null) {
      const root = card.getRootNode();
      const active = root instanceof ShadowRoot ? root.activeElement : document.activeElement;
      if (active !== null && card.contains(active)) {
        return;
      }
    }
    setMinimized(true);
  }, [terminal]);

  // A new collection always re-opens the panel.
  useEffect(() => {
    if (state.status === 'collecting') {
      setMinimized(false);
    }
  }, [state.status]);

  const liveSummary = [
    statusLabel,
    state.platform,
    state.pageType,
    `${t('overlay.collected')} ${state.collectedCount}`,
    `${t('overlay.warnings')} ${state.warningCount}`,
    state.message,
    state.errorCode === undefined ? undefined : `${t('overlay.errorCode')}${state.errorCode}`,
  ]
    .filter((part): part is string => part !== undefined)
    .join(' · ');

  if (minimized) {
    return (
      <Card
        ref={cardRef}
        size="sm"
        role="region"
        aria-label={t('overlay.aria')}
        className="pointer-events-auto w-80 max-w-[calc(100vw-2rem)] border border-border bg-background/95 py-2 shadow-lg backdrop-blur"
      >
        <p className="sr-only" aria-live="polite">
          {liveSummary}
        </p>
        <div className="flex items-center gap-2 px-3">
          <span className={cn('size-2 shrink-0 rounded-full', STATUS_DOT[state.status])} />
          <span className="min-w-0 flex-1 truncate text-xs font-medium" title={state.message}>
            {state.message ?? t('overlay.productName')}
          </span>
          <Badge variant={STATUS_BADGE[state.status]} className="shrink-0">
            {state.errorCode ?? statusLabel}
          </Badge>
          {state.collectedCount > 0 ? (
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
              {state.collectedCount}
            </span>
          ) : null}
          <Button
            size="xs"
            variant="ghost"
            className="ml-auto shrink-0"
            onClick={() => {
              setMinimized(false);
            }}
          >
            {state.status === 'completed' ? t('overlay.viewResults') : t('overlay.view')}
          </Button>
        </div>
      </Card>
    );
  }

  const progressValue =
    state.progress === undefined
      ? null
      : Math.round(Math.min(1, Math.max(0, state.progress)) * 100);

  return (
    <Card
      ref={cardRef}
      role="region"
      aria-label={t('overlay.aria')}
      className="pointer-events-auto w-80 max-w-[calc(100vw-2rem)] gap-3 border border-border bg-background/95 py-3 shadow-xl backdrop-blur"
    >
      <p className="sr-only" aria-live="polite">
        {liveSummary}
      </p>
      <CardHeader className="flex flex-row items-center gap-2 px-3">
        <span className={cn('size-2 shrink-0 rounded-full', STATUS_DOT[state.status])} />
        <CardTitle className="text-sm">{t('overlay.productName')}</CardTitle>
        <Badge variant={STATUS_BADGE[state.status]} className="ml-auto shrink-0">
          {statusLabel}
        </Badge>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={t('overlay.collapse')}
          onClick={() => {
            setMinimized(true);
          }}
        >
          –
        </Button>
      </CardHeader>

      <CardContent className="space-y-2 px-3">
        <div className="flex flex-wrap items-center gap-1">
          {state.platform === undefined ? null : (
            <Badge variant="secondary">{state.platform}</Badge>
          )}
          {state.pageType === undefined ? null : <Badge variant="outline">{state.pageType}</Badge>}
          {actionLabel === undefined ? null : <Badge variant="outline">{actionLabel}</Badge>}
        </div>

        {state.message === undefined ? null : (
          <p className="text-xs leading-snug text-muted-foreground">{state.message}</p>
        )}

        {progressValue === null ? null : <Progress value={progressValue} />}

        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span>
            {t('overlay.collected')}{' '}
            <span className="font-medium tabular-nums">{state.collectedCount}</span>
          </span>
          <span
            className={state.warningCount > 0 ? 'text-amber-600 dark:text-amber-400' : undefined}
          >
            {t('overlay.warnings')}{' '}
            <span className="font-medium tabular-nums">{state.warningCount}</span>
          </span>
        </div>

        {state.status === 'error' ? (
          <div className="space-y-2 rounded-md bg-destructive/10 p-2">
            {state.errorCode === undefined ? null : (
              <p className="text-xs text-destructive">
                {t('overlay.errorCode')}
                <code className="font-mono">{state.errorCode}</code>
              </p>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                actions.onOpenDesktop?.();
              }}
            >
              {t('overlay.openDesktop')}
            </Button>
          </div>
        ) : null}

        {state.captureActive === true ? (
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">
              {t('overlay.sessionCount')}{' '}
              <span className="font-medium tabular-nums" data-testid="session-count">
                {state.sessionCount ?? 0}
              </span>
            </span>
            <Button
              size="sm"
              variant="destructive"
              className="ml-auto"
              data-testid="session-stop"
              onClick={() => {
                actions.onStopCapture?.();
              }}
            >
              {t('overlay.stopCapture')}
            </Button>
          </div>
        ) : state.status === 'idle' && state.pageType === 'search' ? (
          <Button
            size="sm"
            data-testid="session-start"
            onClick={() => {
              actions.onStartCapture?.();
            }}
          >
            {t('overlay.startCapture')}
          </Button>
        ) : null}

        {state.status === 'completed' ? (
          <Button
            size="sm"
            onClick={() => {
              (actions.onViewResults ?? actions.onOpenDesktop)?.();
            }}
          >
            {t('overlay.viewResults')}
          </Button>
        ) : null}

        {state.status === 'collecting' || state.status === 'paused' ? (
          <div className="flex items-center gap-2">
            {state.status === 'collecting' ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  actions.onPause?.();
                }}
              >
                {t('overlay.pause')}
              </Button>
            ) : (
              <Button
                size="sm"
                onClick={() => {
                  actions.onResume?.();
                }}
              >
                {t('overlay.resume')}
              </Button>
            )}
            <Button
              size="sm"
              variant="destructive"
              onClick={() => {
                actions.onCancel?.();
              }}
            >
              {t('overlay.cancel')}
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

/**
 * Mounts the React overlay into the shadow-root element WXT provides.
 *
 * The outer wrapper is `pointer-events-none`, so only the card itself captures
 * clicks and the host page stays fully usable.
 */
export function mountOverlay(
  container: HTMLElement,
  options: OverlayOptions = {},
): OverlayController {
  const wrapper = document.createElement('div');
  wrapper.className =
    'pointer-events-none fixed right-4 bottom-4 z-[2147483647] max-w-[calc(100vw-2rem)] font-sans text-sm';
  container.append(wrapper);

  const root: Root = createRoot(wrapper);
  const actions: OverlayActions = {
    ...(options.onPause === undefined ? {} : { onPause: options.onPause }),
    ...(options.onResume === undefined ? {} : { onResume: options.onResume }),
    ...(options.onCancel === undefined ? {} : { onCancel: options.onCancel }),
    ...(options.onOpenDesktop === undefined ? {} : { onOpenDesktop: options.onOpenDesktop }),
    ...(options.onViewResults === undefined ? {} : { onViewResults: options.onViewResults }),
    ...(options.onStartCapture === undefined ? {} : { onStartCapture: options.onStartCapture }),
    ...(options.onStopCapture === undefined ? {} : { onStopCapture: options.onStopCapture }),
  };

  let state: OverlayState = { ...DEFAULT_STATE, ...options.initial };
  state = {
    ...state,
    status: state.status ?? DEFAULT_STATE.status,
    collectedCount: state.collectedCount ?? 0,
    warningCount: state.warningCount ?? 0,
  };
  let destroyed = false;

  const render = (): void => {
    if (destroyed) {
      return;
    }
    root.render(<ContentOverlay state={state} actions={actions} />);
  };

  render();

  return {
    element: wrapper,
    update(patch: Partial<OverlayState>): void {
      state = { ...state, ...patch };
      render();
    },
    setMessage(message: string): void {
      state = { ...state, message };
      render();
    },
    setStatus(status: OverlayStatus): void {
      state = { ...state, status };
      render();
    },
    destroy(): void {
      if (destroyed) {
        return;
      }
      destroyed = true;
      root.unmount();
      wrapper.remove();
    },
  };
}
