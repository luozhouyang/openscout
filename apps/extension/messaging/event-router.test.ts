import { describe, expect, it } from 'vitest';

import type { MessageEnvelope } from '@openscout/contracts';

import { EventRouter } from './event-router';

const TIMESTAMP = '2026-12-07T00:00:00.000Z';

function envelope(overrides: Partial<MessageEnvelope> = {}): MessageEnvelope {
  return {
    id: 'message-1',
    version: '1',
    type: 'collect.task',
    timestamp: TIMESTAMP,
    source: 'desktop',
    target: 'extension',
    payload: { taskId: 'task-1' },
    ...overrides,
  };
}

describe('EventRouter', () => {
  it('routes known desktop → extension types to their surface', () => {
    const router = new EventRouter();

    expect(router.route(envelope())).toMatchObject({ ok: true, target: 'dispatcher' });
    expect(router.route(envelope({ type: 'task.progress' }))).toMatchObject({
      ok: true,
      target: 'popup',
    });
    expect(router.route(envelope({ type: 'overlay.status' }))).toMatchObject({
      ok: true,
      target: 'overlay',
    });
  });

  it('routes quick add and session acks to the dispatcher surface', () => {
    const router = new EventRouter();
    expect(router.route(envelope({ type: 'collect.quick.ack' }))).toMatchObject({
      ok: true,
      target: 'dispatcher',
    });
    expect(router.route(envelope({ type: 'collect.session.ack' }))).toMatchObject({
      ok: true,
      target: 'dispatcher',
    });
    expect(router.route(envelope({ type: 'collect.result.ack' }))).toMatchObject({
      ok: true,
      target: 'dispatcher',
    });
  });

  it('routes social capture task, cancel, ack and session request envelopes to the dispatcher', () => {
    const router = new EventRouter();
    for (const type of [
      'social.capture.task',
      'social.capture.cancel',
      'social.capture.ack',
      'social.capture.session.request',
    ]) {
      expect(router.route(envelope({ type }))).toMatchObject({ ok: true, target: 'dispatcher' });
    }
  });

  it('drops malformed envelopes with a code', () => {
    const router = new EventRouter();

    expect(router.route(null)).toEqual({ ok: false, code: 'invalid-envelope' });
    expect(router.route({ type: 'collect.task' })).toEqual({
      ok: false,
      code: 'invalid-envelope',
    });
    expect(router.route(envelope({ timestamp: 'not-a-date' }))).toEqual({
      ok: false,
      code: 'invalid-envelope',
    });
  });

  it('drops messages from the wrong source', () => {
    const router = new EventRouter();
    expect(router.route(envelope({ source: 'extension' }))).toEqual({
      ok: false,
      code: 'invalid-source',
    });
  });

  it('drops messages addressed to another endpoint', () => {
    const router = new EventRouter();
    expect(router.route(envelope({ target: 'desktop' }))).toEqual({
      ok: false,
      code: 'invalid-target',
    });
  });

  it('drops unknown message types instead of forwarding them', () => {
    const router = new EventRouter();
    const listeners: string[] = [];
    router.subscribe('dispatcher', (message) => {
      listeners.push(message.type);
    });

    expect(router.route(envelope({ type: 'unknown.type' }))).toEqual({
      ok: false,
      code: 'unknown-type',
    });
    expect(router.dispatch(envelope({ type: 'unknown.type' }))).toEqual({
      ok: false,
      code: 'unknown-type',
    });
    expect(listeners).toEqual([]);
  });

  it('fans out to subscribers and supports unsubscribe', () => {
    const router = new EventRouter();
    const received: string[] = [];
    const unsubscribe = router.subscribe('dispatcher', (message) => {
      received.push(message.type);
    });

    router.dispatch(envelope({ type: 'collect.task' }));
    unsubscribe();
    router.dispatch(envelope({ type: 'collect.task' }));

    expect(received).toEqual(['collect.task']);
  });

  it('routes valid v2 BusinessEnvelope frames to the dispatcher', () => {
    const router = new EventRouter();
    const received: string[] = [];
    router.subscribeExecution('dispatcher', (message) => {
      received.push(message.messageType);
    });
    const business = {
      protocolVersion: 2,
      messageId: 'msg-1',
      messageType: 'task.pause',
      taskId: 'task-1',
      attemptId: 'attempt-1',
      executionId: 'exec-1',
      timestamp: TIMESTAMP,
      payload: { commandId: 'cmd-1' },
    };

    expect(router.routeExecution(business)).toMatchObject({
      ok: true,
      target: 'dispatcher',
      envelope: { messageType: 'task.pause', taskId: 'task-1' },
    });
    expect(router.dispatchExecution(business).ok).toBe(true);
    expect(received).toEqual(['task.pause']);
  });

  it('drops malformed and unknown v2 BusinessEnvelope frames with stable codes', () => {
    const router = new EventRouter();
    expect(router.routeExecution({ protocolVersion: 2 })).toEqual({
      ok: false,
      code: 'invalid-envelope',
    });
    expect(
      router.routeExecution({
        protocolVersion: 2,
        messageId: 'msg-1',
        messageType: 'unknown.type',
        taskId: 'task-1',
        attemptId: 'attempt-1',
        executionId: 'exec-1',
        timestamp: TIMESTAMP,
        payload: {},
      }),
    ).toEqual({ ok: false, code: 'unknown-type' });
  });
});
