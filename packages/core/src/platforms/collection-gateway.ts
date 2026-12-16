import type {
  CollectAction,
  CollectPlatform,
  CollectResultPayload,
} from '@product-scout/contracts';

import type {
  CollectionGateway,
  CollectionGatewayRequest,
} from './gateway-marketplace-connector.ts';

export type {
  CollectionGateway,
  CollectionGatewayRequest,
} from './gateway-marketplace-connector.ts';

export interface CollectTaskSenderResult {
  taskId: string;
  platform: string;
  pageUrl: string;
  records: unknown[];
  extractedAt: string;
  warnings: string[];
  nextCheckpoint?: string;
}

export interface CollectTaskSender {
  sendTask(input: CollectionGatewayRequest): Promise<CollectTaskSenderResult>;
}

export function createExtensionCollectionGateway(sender: CollectTaskSender): CollectionGateway {
  return {
    async collect(input: CollectionGatewayRequest): Promise<CollectResultPayload> {
      const result = await sender.sendTask(input);
      return {
        taskId: result.taskId,
        platform: result.platform,
        action: input.action,
        pageUrl: result.pageUrl,
        records: result.records,
        extractedAt: result.extractedAt,
        warnings: result.warnings,
        ...(result.nextCheckpoint === undefined ? {} : { nextCheckpoint: result.nextCheckpoint }),
      } as CollectResultPayload;
    },
  };
}

export type { CollectAction, CollectPlatform };
