import { describe, expect, it, vi } from 'vitest';

import { isPageVisible, waitForPageVisible, type VisibilitySource } from './visibility.ts';

/** A fake source that records listener registrations and can flip visibility. */
class FakeVisibilitySource implements VisibilitySource {
  visibilityState: DocumentVisibilityState;

  readonly added: string[] = [];
  readonly removed: string[] = [];

  private readonly target = new EventTarget();

  constructor(visibilityState: DocumentVisibilityState = 'hidden') {
    this.visibilityState = visibilityState;
  }

  addEventListener(type: 'visibilitychange', listener: EventListener): void {
    this.added.push(type);
    this.target.addEventListener(type, listener);
  }

  removeEventListener(type: 'visibilitychange', listener: EventListener): void {
    this.removed.push(type);
    this.target.removeEventListener(type, listener);
  }

  setVisibility(visibilityState: DocumentVisibilityState): void {
    this.visibilityState = visibilityState;
    this.target.dispatchEvent(new Event('visibilitychange'));
  }
}

describe('isPageVisible', () => {
  it('treats only an explicit hidden state as invisible', () => {
    expect(isPageVisible({ visibilityState: 'visible' })).toBe(true);
    expect(isPageVisible({ visibilityState: 'hidden' })).toBe(false);
  });

  it('falls back to the live document only when called without a source', () => {
    expect(isPageVisible()).toBe(document.visibilityState !== 'hidden');
  });
});

describe('waitForPageVisible', () => {
  it('resolves true immediately when the page is already visible', async () => {
    const source = new FakeVisibilitySource('visible');
    const controller = new AbortController();
    const addListener = vi.spyOn(source, 'addEventListener');

    await expect(waitForPageVisible(source, controller.signal)).resolves.toBe(true);

    expect(addListener).not.toHaveBeenCalled();
    expect(source.added).toEqual([]);
    expect(source.removed).toEqual([]);
  });

  it('resolves true when visible even if the signal is already aborted', async () => {
    const source = new FakeVisibilitySource('visible');
    const controller = new AbortController();
    controller.abort();

    await expect(waitForPageVisible(source, controller.signal)).resolves.toBe(true);

    expect(source.added).toEqual([]);
  });

  it('waits for a hidden page to become visible and removes its listener', async () => {
    const source = new FakeVisibilitySource('hidden');
    const pending = waitForPageVisible(source);

    expect(source.added).toEqual(['visibilitychange']);

    // A non-visible change must not settle the promise.
    source.setVisibility('hidden');
    source.setVisibility('visible');

    await expect(pending).resolves.toBe(true);
    expect(source.removed).toEqual(['visibilitychange']);

    // The listener is gone; a later change cannot resolve the promise twice.
    source.setVisibility('hidden');
    source.setVisibility('visible');
    expect(source.removed).toEqual(['visibilitychange']);
  });

  it('resolves false when the signal aborts while the page is hidden', async () => {
    const source = new FakeVisibilitySource('hidden');
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener');

    const pending = waitForPageVisible(source, controller.signal);
    expect(source.added).toEqual(['visibilitychange']);

    controller.abort();

    await expect(pending).resolves.toBe(false);
    expect(source.removed).toEqual(['visibilitychange']);
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));

    // A visibility change after the abort is ignored.
    source.setVisibility('visible');
    expect(source.removed).toEqual(['visibilitychange']);
  });

  it('resolves false without listeners when the signal is already aborted', async () => {
    const source = new FakeVisibilitySource('hidden');
    const controller = new AbortController();
    controller.abort();

    await expect(waitForPageVisible(source, controller.signal)).resolves.toBe(false);

    expect(source.added).toEqual([]);
    expect(source.removed).toEqual([]);
  });

  it('keeps the visible result when the signal aborts after the page appeared', async () => {
    const source = new FakeVisibilitySource('hidden');
    const controller = new AbortController();
    const pending = waitForPageVisible(source, controller.signal);

    source.setVisibility('visible');
    await expect(pending).resolves.toBe(true);

    // The abort listener was removed with the visibility listener; aborting now
    // must not throw or replace the result.
    controller.abort();
    await expect(pending).resolves.toBe(true);
    expect(source.removed).toEqual(['visibilitychange']);
  });

  it('removes the visibility and abort listeners on the abort exit path', async () => {
    const source = new FakeVisibilitySource('hidden');
    const controller = new AbortController();
    const addAbort = vi.spyOn(controller.signal, 'addEventListener');
    const removeAbort = vi.spyOn(controller.signal, 'removeEventListener');

    const pending = waitForPageVisible(source, controller.signal);

    expect(addAbort).toHaveBeenCalledTimes(1);
    expect(addAbort).toHaveBeenCalledWith('abort', expect.any(Function));

    source.setVisibility('visible');
    await expect(pending).resolves.toBe(true);

    expect(source.added).toEqual(['visibilitychange']);
    expect(source.removed).toEqual(['visibilitychange']);
    expect(removeAbort).toHaveBeenCalledTimes(1);
    expect(removeAbort).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});
