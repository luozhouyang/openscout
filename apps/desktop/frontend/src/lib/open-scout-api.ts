import type { UiEventChannel, UiEventPayload } from '@openscout/api-schema';

import type { BindingApi } from './binding-api';

/**
 * Public API client surface exposed to routes, hooks and the window bridge.
 * Every retained operation resolves through Wails generated bindings.
 */
export type OpenScoutApi = BindingApi & {
  invoke(channel: string, input?: unknown): Promise<unknown>;
  on<K extends UiEventChannel>(
    event: K,
    listener: (payload: UiEventPayload<K>) => void,
  ): () => void;
  social: BindingApi['social'] & {
    onCaptureUpdated: (
      listener: (payload: UiEventPayload<'social.capture.updated'>) => void,
    ) => () => void;
  };
};
