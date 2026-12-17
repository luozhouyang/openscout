import {
  createApiClient,
  ApiError,
  type ApiClient,
  type ApiClientOptions,
  type ApiSocketLike,
} from '@openscout/api-client';
import type {
  ExtensionOpenStorePageOutput,
  ReportsOpenInput,
  ReportsOpenOutput,
  SocialListCapturesInput,
  SocialListCapturesOutput,
  UiEventPayload,
} from '@openscout/api-schema';
import { EXTENSION_STORE_URL, serializeIpcError } from '@openscout/contracts';

export type BrowserSocketLike = ApiSocketLike;

export interface BrowserApiOptions extends ApiClientOptions {
  openWindow?: ((url: string) => void) | undefined;
}

export type OpenScoutApi = ApiClient & {
  invoke(channel: string, input?: unknown): Promise<unknown>;
  extension: ApiClient['extension'] & {
    openStorePage: () => Promise<ExtensionOpenStorePageOutput>;
  };
  reports: ApiClient['reports'] & {
    open: (input: ReportsOpenInput) => Promise<ReportsOpenOutput>;
  };
  social: ApiClient['social'] & {
    listCaptures: (input?: SocialListCapturesInput) => Promise<SocialListCapturesOutput>;
    onCaptureUpdated: (
      listener: (payload: UiEventPayload<'social.capture.updated'>) => void,
    ) => () => void;
  };
};

function callOperation(client: ApiClient, channel: string, input: unknown): Promise<unknown> {
  const parts = channel.split('.');
  let target: unknown = client;
  for (const part of parts.slice(0, -1)) {
    target = (target as Record<string, unknown>)[part];
  }
  const method = (target as Record<string, unknown>)[parts[parts.length - 1] ?? ''];
  if (typeof method !== 'function') {
    return Promise.reject(new Error(`Unknown API operation: ${channel}`));
  }
  return (method as (value: unknown) => Promise<unknown>).call(target, input);
}

export function createBrowserApi(options: BrowserApiOptions = {}): OpenScoutApi {
  const openWindow =
    options.openWindow ??
    ((url: string) => {
      if (typeof window !== 'undefined') {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    });

  const client = createApiClient({
    ...options,
    onReconnect: () => {
      options.onReconnect?.();
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('openscout:reconnected'));
      }
    },
  });

  const openReportFile = (reportId: string): void => {
    openWindow(`/api/reports/${encodeURIComponent(reportId)}/file`);
  };

  const invoke = async (channel: string, input?: unknown): Promise<unknown> => {
    let result: unknown;
    try {
      result = await callOperation(client, channel, input);
    } catch (error) {
      if (error instanceof ApiError) {
        throw new Error(
          serializeIpcError({
            code: error.code,
            message: error.message,
            retryable: error.retryable,
            ...(error.context === undefined ? {} : { context: error.context }),
          }),
        );
      }
      throw error;
    }
    if (channel === 'reports.open') {
      const reportId =
        typeof input === 'object' && input !== null && 'reportId' in input
          ? (input as { reportId?: unknown }).reportId
          : undefined;
      if (typeof reportId === 'string') {
        openReportFile(reportId);
      }
    }
    return result;
  };

  return {
    ...client,
    invoke,
    extension: {
      ...client.extension,
      openStorePage: async () => {
        const result = await client.extension.openStorePage();
        if (result.ok) openWindow(EXTENSION_STORE_URL);
        return result;
      },
    },
    reports: {
      ...client.reports,
      open: async (input) => {
        const result = await client.reports.open(input);
        openReportFile(input.reportId);
        return result;
      },
    },
    social: {
      ...client.social,
      listCaptures: (input) => client.social.listCaptures(input ?? {}),
      onCaptureUpdated: (listener) => client.on('social.capture.updated', listener),
    },
  };
}
