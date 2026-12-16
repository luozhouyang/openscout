import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NavigationWatcher } from './navigation';

const INITIAL_URL = window.location.href;

describe('NavigationWatcher', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.history.replaceState({}, '', '/start');
  });

  afterEach(() => {
    vi.useRealTimers();
    window.history.replaceState({}, '', INITIAL_URL);
  });

  it('reports popstate navigations with both URLs', () => {
    const watcher = new NavigationWatcher({ intervalMs: 500 });
    const changes: Array<{ url: string; previousUrl: string }> = [];
    watcher.onChange((url, previousUrl) => {
      changes.push({ url, previousUrl });
    });

    const startUrl = window.location.href;
    watcher.start();
    window.history.pushState({}, '', '/next');
    window.dispatchEvent(new PopStateEvent('popstate'));

    expect(changes).toEqual([{ url: window.location.href, previousUrl: startUrl }]);
  });

  it('detects history.pushState changes through URL polling', () => {
    const watcher = new NavigationWatcher({ intervalMs: 500 });
    const changes = vi.fn();
    watcher.onChange(changes);
    watcher.start();

    window.history.pushState({}, '', '/spa-route');
    vi.advanceTimersByTime(499);
    expect(changes).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(changes).toHaveBeenCalledTimes(1);
    expect(changes).toHaveBeenCalledWith(window.location.href, expect.stringContaining('/start'));

    vi.advanceTimersByTime(2_000);
    expect(changes).toHaveBeenCalledTimes(1);
  });

  it('does not report an unchanged URL on popstate', () => {
    const watcher = new NavigationWatcher({ intervalMs: 500 });
    const changes = vi.fn();
    watcher.onChange(changes);
    watcher.start();

    window.dispatchEvent(new PopStateEvent('popstate'));
    vi.advanceTimersByTime(1_000);

    expect(changes).not.toHaveBeenCalled();
  });

  it('stops reporting after unsubscribe and stop', () => {
    const watcher = new NavigationWatcher({ intervalMs: 500 });
    const changes = vi.fn();
    const unsubscribe = watcher.onChange(changes);
    watcher.start();

    unsubscribe();
    window.history.pushState({}, '', '/after-unsubscribe');
    window.dispatchEvent(new PopStateEvent('popstate'));
    vi.advanceTimersByTime(1_000);
    expect(changes).not.toHaveBeenCalled();

    const second = vi.fn();
    watcher.onChange(second);
    watcher.stop();
    window.history.pushState({}, '', '/after-stop');
    vi.advanceTimersByTime(1_000);
    expect(second).not.toHaveBeenCalled();
  });

  it('notifies every listener even when one throws', () => {
    const watcher = new NavigationWatcher({ intervalMs: 500 });
    const healthy = vi.fn();
    watcher.onChange(() => {
      throw new Error('listener failed');
    });
    watcher.onChange(healthy);
    watcher.start();

    window.history.pushState({}, '', '/throws');
    vi.advanceTimersByTime(500);

    expect(healthy).toHaveBeenCalledTimes(1);
  });
});
