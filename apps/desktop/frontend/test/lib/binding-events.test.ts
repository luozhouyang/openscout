import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import { uiEventPayloadSchemas } from '@openscout/api-schema';

import {
  bindingEventByChannel,
  createEventBridge,
  defaultEventBridge,
  extractBindingEventData,
  type BindingEventsRuntime,
  type WailsEventLike,
} from '../../src/lib/binding-events';

function createFakeRuntime() {
  const handlers = new Map<string, Set<(event: WailsEventLike | unknown) => void>>();
  const unsubscribes: Array<ReturnType<typeof vi.fn>> = [];
  const On = vi.fn(
    (eventName: string, callback: (event: WailsEventLike | unknown) => void) => {
      const listeners = handlers.get(eventName) ?? new Set();
      listeners.add(callback);
      handlers.set(eventName, listeners);
      const unsubscribe = vi.fn(() => {
        listeners.delete(callback);
      });
      unsubscribes.push(unsubscribe);
      return unsubscribe;
    },
  );
  const runtime: BindingEventsRuntime = { On };
  return {
    runtime,
    On,
    unsubscribes,
    emit(eventName: string, event: unknown) {
      for (const handler of handlers.get(eventName) ?? []) {
        handler(event);
      }
    },
  };
}

describe('binding event mapping', () => {
  it('maps every retained ui event channel and excludes agent.stream', () => {
    const schemaChannels = Object.keys(uiEventPayloadSchemas).filter(
      (channel) => channel !== 'agent.stream',
    );
    expect(Object.keys(bindingEventByChannel).sort()).toEqual(schemaChannels.sort());
    expect('agent.stream' in bindingEventByChannel).toBe(false);
  });

  it('matches the generated event constants in bindings/events/index.ts', () => {
    const eventsFile = [
      resolve(process.cwd(), 'bindings/events/index.ts'),
      resolve(process.cwd(), 'apps/desktop/frontend/bindings/events/index.ts'),
    ].find((candidate) => existsSync(candidate));
    if (eventsFile === undefined) {
      throw new Error('Could not locate generated bindings/events/index.ts');
    }
    const source = readFileSync(eventsFile, 'utf8');
    const generated = new Map<string, string>();
    for (const match of source.matchAll(/export const (\w+) = "([^"]+)";/g)) {
      generated.set(match[1] ?? '', match[2] ?? '');
    }

    expect(generated.size).toBeGreaterThan(0);
    for (const [constantName, eventName] of generated) {
      expect(
        Object.values(bindingEventByChannel),
        `generated constant ${constantName}`,
      ).toContain(eventName);
    }
    for (const eventName of Object.values(bindingEventByChannel)) {
      expect(
        [...generated.values()],
        `mapping for ${eventName}`,
      ).toContain(eventName);
    }
  });
});

describe('createEventBridge', () => {
  it('maps ui channels to generated event constants and subscribes', () => {
    const fake = createFakeRuntime();
    const bridge = createEventBridge(fake.runtime);
    const listener = vi.fn();

    bridge.subscribe('research.task.updated', listener);

    expect(fake.On).toHaveBeenCalledWith('research.task.updated', expect.any(Function));
    fake.emit('research.task.updated', {
      name: 'research.task.updated',
      data: { id: 'task-1' },
    });
    expect(listener).toHaveBeenCalledWith({ id: 'task-1' });
  });

  it('subscribes every non-removed channel through its mapping', () => {
    for (const [channel, eventName] of Object.entries(bindingEventByChannel)) {
      const fake = createFakeRuntime();
      const bridge = createEventBridge(fake.runtime);
      const listener = vi.fn();
      bridge.subscribe(channel, listener);
      expect(fake.On).toHaveBeenCalledWith(eventName, expect.any(Function));
      fake.emit(eventName, { data: { channel } });
      expect(listener).toHaveBeenCalledWith({ channel });
    }
  });

  it('unsubscribes from the runtime and stops delivering payloads', () => {
    const fake = createFakeRuntime();
    const bridge = createEventBridge(fake.runtime);
    const listener = vi.fn();

    const unsubscribe = bridge.subscribe('extension.statusChanged', listener);
    fake.emit('extension.statusChanged', { data: { enabled: true } });
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    expect(fake.unsubscribes[0]).toHaveBeenCalledTimes(1);
    fake.emit('extension.statusChanged', { data: { enabled: false } });
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    expect(fake.unsubscribes[0]).toHaveBeenCalledTimes(1);
  });

  it('extracts event.data from Wails event envelopes', () => {
    expect(extractBindingEventData({ name: 'x', data: { id: 1 } })).toEqual({ id: 1 });
    expect(extractBindingEventData({ id: 1 })).toEqual({ id: 1 });
  });

  it('supports a custom map, lowercase runtime on(), and unknown channels', () => {
    const on = vi.fn().mockReturnValue(() => {});
    const bridge = createEventBridge(
      { On: undefined as never, on },
      { custom: 'generated.custom' },
    );
    const listener = vi.fn();
    bridge.subscribe('custom', listener);
    expect(on).toHaveBeenCalledWith('generated.custom', expect.any(Function));

    const unknownUnsub = bridge.subscribe('agent.stream', listener);
    expect(typeof unknownUnsub).toBe('function');
    unknownUnsub();
    expect(on).toHaveBeenCalledTimes(1);
  });

  it('exports a default bridge safe to import before runtime wiring', () => {
    expect(typeof defaultEventBridge.subscribe).toBe('function');
    expect(typeof defaultEventBridge.subscribe('unknown.channel', vi.fn())).toBe('function');
  });
});
