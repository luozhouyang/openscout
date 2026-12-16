import type { AuthState, CollectAction } from '@product-scout/contracts';

/** Command asking the content script to extract the current page. */
export const COLLECT_MESSAGE_TYPE = 'pi.collect';

const COLLECT_ACTIONS: Set<CollectAction> = new Set<CollectAction>([
  'search',
  'listing_detail',
  'seller_detail',
  'reviews',
]);

const AUTH_STATES: Set<AuthState> = new Set<AuthState>(['authenticated', 'anonymous', 'unknown']);

export interface CollectRequest {
  type: typeof COLLECT_MESSAGE_TYPE;
  taskId?: string;
  platform?: string;
  action?: CollectAction;
  url?: string;
  checkpoint?: string;
  maxItems?: number;
  pageIndex?: number;
  expectedAuthState?: AuthState;
}

function readAction(value: unknown): CollectAction | undefined {
  return typeof value === 'string' && COLLECT_ACTIONS.has(value as CollectAction)
    ? (value as CollectAction)
    : undefined;
}

function readAuthState(value: unknown): AuthState | undefined {
  return typeof value === 'string' && AUTH_STATES.has(value as AuthState)
    ? (value as AuthState)
    : undefined;
}

function readPositiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

function readNonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/**
 * Parses a `pi.collect` message, dropping invalid pagination/auth values
 * instead of guessing. Non-collect messages return `undefined`.
 */
export function parseCollectRequest(message: Record<string, unknown>): CollectRequest | undefined {
  if (message['type'] !== COLLECT_MESSAGE_TYPE) {
    return undefined;
  }

  const taskId = typeof message['taskId'] === 'string' ? message['taskId'] : undefined;
  const platform = typeof message['platform'] === 'string' ? message['platform'] : undefined;
  const action = readAction(message['action']);
  const url = typeof message['url'] === 'string' ? message['url'] : undefined;
  const checkpoint =
    typeof message['checkpoint'] === 'string' && message['checkpoint'].length > 0
      ? message['checkpoint']
      : undefined;
  const maxItems = readPositiveInt(message['maxItems']);
  const pageIndex = readNonNegativeInt(message['pageIndex']);
  const expectedAuthState = readAuthState(message['expectedAuthState']);

  return {
    type: COLLECT_MESSAGE_TYPE,
    ...(taskId === undefined ? {} : { taskId }),
    ...(platform === undefined ? {} : { platform }),
    ...(action === undefined ? {} : { action }),
    ...(url === undefined ? {} : { url }),
    ...(checkpoint === undefined ? {} : { checkpoint }),
    ...(maxItems === undefined ? {} : { maxItems }),
    ...(pageIndex === undefined ? {} : { pageIndex }),
    ...(expectedAuthState === undefined ? {} : { expectedAuthState }),
  };
}
