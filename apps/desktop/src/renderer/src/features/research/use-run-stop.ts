import { useState } from 'react';

import { invokeIpc } from '../../lib/ipc';

export interface RunStopController {
  stopping: boolean;
  stopError: boolean;
  stop: () => void;
}

/**
 * Stops the active run through the streaming bridge: reconnect resolves the
 * live run id, then cancel ends it. Shared by the header and the composer so
 * both Stop controls drive one request and one busy state.
 */
export function useRunStop(
  sessionId: string | undefined,
  onStopped?: () => void,
): RunStopController {
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState(false);

  const stop = (): void => {
    if (sessionId === undefined) {
      return;
    }

    setStopping(true);
    setStopError(false);
    void (async () => {
      try {
        const { runId } = await invokeIpc('agent.chat.reconnect', { sessionId });
        if (runId !== undefined) {
          await invokeIpc('agent.chat.cancel', { sessionId, runId });
        }
      } catch {
        setStopError(true);
      } finally {
        setStopping(false);
        // The persisted session status changes on abort; refresh even when the
        // run had already settled so a stale Stop button disappears.
        onStopped?.();
      }
    })();
  };

  return { stopping, stopError, stop };
}
