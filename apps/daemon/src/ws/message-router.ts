import {
  DESKTOP_FOCUS_ENVELOPE_TYPE,
  QUICK_CAPTURE_REQUEST_ENVELOPE_TYPE,
  QUICK_COLLECT_ENVELOPE_TYPE,
  SESSION_COLLECT_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_STATUS_ENVELOPE_TYPE,
  type MessageEnvelope,
} from '@openscout/contracts';
import type { CollectionService } from '@openscout/core';
import type { Logger } from 'pino';

import type { DesktopSocialCapture } from '../services/container.ts';
import type { ExtensionGateway } from './gateway.ts';
import { handleCollectResult } from './handlers/collect-result.ts';
import { handleDesktopFocus } from './handlers/desktop-focus.ts';
import { handleQuickCaptureRequest, handleQuickCollect } from './handlers/quick.ts';
import { handleSessionCollect } from './handlers/session-collect.ts';
import { handleSocialCaptureBatch, handleSocialCaptureStatus } from './handlers/social-capture.ts';
import { taskEventHandlers } from './handlers/task-events.ts';
import type { createQuickHandler } from './handlers/quick-collect.ts';
import type { createSessionHandler } from './handlers/session-collect.ts';

export interface ExtensionMessageContext {
  gateway: ExtensionGateway;
  collectionService: CollectionService;
  socialCapture: DesktopSocialCapture;
  quickHandler: ReturnType<typeof createQuickHandler>;
  sessionHandler: ReturnType<typeof createSessionHandler>;
  logger?: Logger | undefined;
  suppressGatewayFailureEvents<T>(fn: () => T): T;
}

export type ExtensionMessageHandler = (
  context: ExtensionMessageContext,
  envelope: MessageEnvelope,
) => void | Promise<void>;

export interface ExtensionMessageRouter {
  handle(envelope: MessageEnvelope): Promise<void>;
  resetConnection(): void;
}

export function createExtensionMessageRouter(
  context: ExtensionMessageContext,
): ExtensionMessageRouter {
  const handlers = new Map<string, ExtensionMessageHandler>([
    [DESKTOP_FOCUS_ENVELOPE_TYPE, handleDesktopFocus],
    [QUICK_COLLECT_ENVELOPE_TYPE, handleQuickCollect],
    [QUICK_CAPTURE_REQUEST_ENVELOPE_TYPE, handleQuickCaptureRequest],
    [SESSION_COLLECT_ENVELOPE_TYPE, handleSessionCollect],
    [SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, handleSocialCaptureBatch],
    [SOCIAL_CAPTURE_STATUS_ENVELOPE_TYPE, handleSocialCaptureStatus],
    ['collect.result', handleCollectResult],
    ...Object.entries(taskEventHandlers),
  ]);
  let awaitingReconnect = true;

  return {
    resetConnection(): void {
      awaitingReconnect = true;
    },
    async handle(envelope: MessageEnvelope): Promise<void> {
      if (envelope.source !== 'extension' || envelope.target !== 'desktop') return;
      if (awaitingReconnect) {
        awaitingReconnect = false;
        void context.collectionService.retryWaitingTasks().catch((error: unknown) => {
          context.logger?.error({ err: error }, 'failed to resume waiting collection tasks');
        });
      }
      const handler = handlers.get(envelope.type);
      try {
        if (handler === undefined) {
          context.gateway.handleEnvelope(envelope);
          return;
        }
        await handler(context, envelope);
      } catch (error) {
        context.logger?.error(
          { err: error, type: envelope.type },
          'failed to handle extension envelope',
        );
      }
    },
  };
}
