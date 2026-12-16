import type { Evidence, IpcInput, IpcOutput } from '@openscout/contracts';
import { AppError } from '@openscout/shared';

/**
 * `evidence.get` IPC handler.
 *
 * Returns the persisted evidence row exactly as stored: source type, URL,
 * observation time, raw/normalized values, method and confidence all come from
 * SQLite. Nothing is inferred when a field is absent.
 *
 * Registration is intentionally not performed here; the router owns it.
 */

export const EVIDENCE_IPC_CHANNELS = ['evidence.get'] as const;

export type EvidenceIpcChannel = (typeof EVIDENCE_IPC_CHANNELS)[number];

export type EvidenceIpcHandlers = {
  [K in EvidenceIpcChannel]: (input: IpcInput<K>) => Promise<IpcOutput<K>>;
};

/** The narrow repository surface this handler needs. */
export interface EvidenceRecordSource {
  findById: (id: string) => Evidence | undefined;
}

export interface EvidenceIpcDependencies {
  evidence: EvidenceRecordSource;
}

export function createEvidenceIpcHandlers(
  dependencies: EvidenceIpcDependencies,
): EvidenceIpcHandlers {
  return {
    'evidence.get': async (input) => {
      const evidence = dependencies.evidence.findById(input.evidenceId);
      if (evidence === undefined) {
        throw new AppError('INVALID_INPUT', `evidence not found: ${input.evidenceId}`, {
          context: { reason: 'not_found', evidenceId: input.evidenceId },
        });
      }
      return evidence;
    },
  };
}
