import { fireEvent } from '@testing-library/react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: { get: vi.fn().mockResolvedValue({}) },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
  },
}));

import { mountOverlay, type OverlayController } from './content-overlay';

let controller: OverlayController | undefined;
let container: HTMLDivElement | undefined;

afterEach(() => {
  controller?.destroy();
  controller = undefined;
  container?.remove();
  container = undefined;
});

async function mount(options: Parameters<typeof mountOverlay>[1] = {}): Promise<HTMLDivElement> {
  container = document.createElement('div');
  document.body.append(container);
  await act(async () => {
    controller = mountOverlay(container as HTMLDivElement, options);
  });
  return container;
}

describe('content overlay session controls', () => {
  it('starts capture from an idle search page and shows the running count', async () => {
    const onStartCapture = vi.fn();
    const onStopCapture = vi.fn();
    const element = await mount({
      initial: { pageType: 'search' },
      onStartCapture,
      onStopCapture,
    });

    const start = element.querySelector('[data-testid="session-start"]');
    expect(start).not.toBeNull();
    fireEvent.click(start as Element);
    expect(onStartCapture).toHaveBeenCalledTimes(1);

    await act(async () => {
      controller?.update({ captureActive: true, sessionCount: 3 });
    });
    expect(element.querySelector('[data-testid="session-count"]')?.textContent).toBe('3');
    expect(element.querySelector('[data-testid="session-start"]')).toBeNull();

    fireEvent.click(element.querySelector('[data-testid="session-stop"]') as Element);
    expect(onStopCapture).toHaveBeenCalledTimes(1);
  });

  it('does not offer session capture outside a search page', async () => {
    const element = await mount({ initial: { pageType: 'listing' } });

    expect(element.querySelector('[data-testid="session-start"]')).toBeNull();
    expect(element.querySelector('[data-testid="session-stop"]')).toBeNull();
  });
});
