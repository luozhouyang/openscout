import type { CollectResultPayload, MessageEnvelope } from '@openscout/contracts';

import type { ExtensionMessageContext } from '../message-router.ts';

function readTaskId(envelope: MessageEnvelope): string | undefined {
  const payload = envelope.payload;
  if (typeof payload === 'object' && payload !== null && !Array.isArray(payload)) {
    const taskId = (payload as Record<string, unknown>)['taskId'];
    if (typeof taskId === 'string' && taskId.length > 0) return taskId;
  }
  return typeof envelope.correlationId === 'string' && envelope.correlationId.length > 0
    ? envelope.correlationId
    : undefined;
}

async function ackResult(
  context: ExtensionMessageContext,
  payload: CollectResultPayload,
): Promise<void> {
  const taskId = payload?.taskId;
  if (typeof taskId !== 'string' || taskId.length === 0) return;
  try {
    await context.gateway.ackResult({
      taskId,
      pageIndex: payload.pageIndex ?? 0,
      chunkIndex: payload.chunkIndex ?? 0,
    });
  } catch (error) {
    context.logger?.warn(
      { err: error, taskId },
      'failed to acknowledge committed collection chunk',
    );
  }
}

async function failIngestion(
  context: ExtensionMessageContext,
  envelope: MessageEnvelope,
  error: unknown,
): Promise<void> {
  const taskId = readTaskId(envelope);
  if (taskId === undefined) {
    context.logger?.warn(
      { envelopeId: envelope.id },
      'ingestion failed without a task id; rejecting all pending extension tasks',
    );
    context.gateway.handleDisconnect();
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  const service = context.collectionService;
  if (typeof service.handleIngestionFailure === 'function') {
    try {
      await service.handleIngestionFailure(taskId, error);
    } catch (serviceError) {
      context.logger?.error(
        { err: serviceError, taskId },
        'failed to coordinate collection ingestion failure',
      );
    }
  } else {
    service.handleFailed(taskId, `INGESTION_FAILED: ${message}`, 'INGESTION_FAILED');
  }
  context.suppressGatewayFailureEvents(() => {
    context.gateway.handleEnvelope({
      ...envelope,
      id: `${envelope.id}:ingestion-failed`,
      type: 'task.failed',
      timestamp: new Date().toISOString(),
      payload: { taskId, error: `INGESTION_FAILED: ${message}`, errorCode: 'INGESTION_FAILED' },
    });
  });
}

export async function handleCollectResult(
  context: ExtensionMessageContext,
  envelope: MessageEnvelope,
): Promise<void> {
  const payload = envelope.payload as CollectResultPayload;
  try {
    await context.collectionService.handleResult(payload);
  } catch (error) {
    context.logger?.error(
      { err: error, taskId: readTaskId(envelope) },
      'collection chunk ingestion failed',
    );
    await failIngestion(context, envelope, error);
    return;
  }
  context.gateway.handleEnvelope(envelope);
  await ackResult(context, payload);
}
