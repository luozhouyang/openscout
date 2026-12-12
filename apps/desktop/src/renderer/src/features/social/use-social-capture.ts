import type {
  SocialCaptureRunSummary,
  SocialStartCaptureInput,
  SocialStartCaptureSessionInput,
} from '@product-scout/contracts';
import { useCallback, useState } from 'react';

import { invokeIpc } from '../../lib/ipc';

export interface UseStartCaptureResult {
  start: (input: SocialStartCaptureInput) => Promise<SocialCaptureRunSummary>;
  starting: boolean;
}

/**
 * Start-capture action used by the form. Components never call `invokeIpc`
 * directly; this hook owns the one renderer entry point for a capture start.
 */
export function useStartCapture(): UseStartCaptureResult {
  const [starting, setStarting] = useState(false);

  const start = useCallback(async (input: SocialStartCaptureInput) => {
    setStarting(true);
    try {
      return await invokeIpc('social.startCapture', input);
    } finally {
      setStarting(false);
    }
  }, []);

  return { start, starting };
}

export interface UseStartSessionResult {
  startSession: (input: SocialStartCaptureSessionInput) => Promise<{ requestId: string }>;
  startingSession: boolean;
}

/**
 * User-assisted session start used by the form. It only asks the extension
 * for host permission; the desktop creates no run and the session appears in
 * the run list after the extension's first batch.
 */
export function useStartSession(): UseStartSessionResult {
  const [startingSession, setStartingSession] = useState(false);

  const startSession = useCallback(async (input: SocialStartCaptureSessionInput) => {
    setStartingSession(true);
    try {
      return await invokeIpc('social.startSession', input);
    } finally {
      setStartingSession(false);
    }
  }, []);

  return { startSession, startingSession };
}

export interface UseCancelCaptureResult {
  cancel: (runId: string) => Promise<SocialCaptureRunSummary>;
  /** Run currently being cancelled, so only its row shows a pending label. */
  cancellingRunId: string | undefined;
}

/** Cancel-capture action used by the run list. */
export function useCancelCapture(): UseCancelCaptureResult {
  const [cancellingRunId, setCancellingRunId] = useState<string | undefined>(undefined);

  const cancel = useCallback(async (runId: string) => {
    setCancellingRunId(runId);
    try {
      return await invokeIpc('social.cancelCapture', { runId });
    } finally {
      setCancellingRunId(undefined);
    }
  }, []);

  return { cancel, cancellingRunId };
}
