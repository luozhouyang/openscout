import type {
  ResearchArtifact,
  ResearchArtifactKind,
  ResearchCoverage,
  ResearchCriticFinding,
} from '@product-scout/contracts';

export const SIX_QUESTION_ARTIFACT_KINDS: readonly ResearchArtifactKind[] = [
  'discovery',
  'customer',
  'market',
  'competition',
  'profit',
  'entry',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isEmptyOutput(output: unknown): boolean {
  if (output === undefined || output === null) return true;
  if (typeof output === 'string') return output.trim().length === 0;
  if (Array.isArray(output)) return output.length === 0;
  if (isRecord(output)) return Object.keys(output).length === 0;
  return false;
}

function trendDirectionOf(output: unknown): string | undefined {
  if (!isRecord(output)) return undefined;
  const direct = output['trendDirection'];
  if (typeof direct === 'string') return direct;
  const nested = output['niches'];
  if (Array.isArray(nested)) {
    for (const item of nested) {
      if (
        isRecord(item) &&
        typeof item['trendDirection'] === 'string' &&
        item['trendDirection'] !== 'unknown'
      ) {
        return item['trendDirection'];
      }
    }
  }
  return undefined;
}

export function validateSixQuestionArtifacts(
  artifacts: readonly ResearchArtifact[],
  coverage: ResearchCoverage,
): ResearchCriticFinding[] {
  const findings: ResearchCriticFinding[] = [];
  const present = new Set(artifacts.map((artifact) => artifact.kind));

  for (const kind of SIX_QUESTION_ARTIFACT_KINDS) {
    if (!present.has(kind)) {
      findings.push({
        code: 'missing_question_artifact',
        severity: 'warning',
        message: `No ${kind} artifact recorded for the six-question framework.`,
      });
    }
  }

  for (const artifact of artifacts) {
    if (!SIX_QUESTION_ARTIFACT_KINDS.includes(artifact.kind)) continue;
    if (isEmptyOutput(artifact.output)) {
      findings.push({
        code: 'empty_artifact',
        severity: 'error',
        message: `${artifact.kind} artifact has empty output.`,
        artifactId: artifact.id,
      });
      continue;
    }
    if (artifact.kind === 'discovery' && coverage.observationPoints < 2) {
      const direction = trendDirectionOf(artifact.output);
      if (direction !== undefined && direction !== 'unknown') {
        findings.push({
          code: 'contradiction',
          severity: 'error',
          message: `Discovery claims trend "${direction}" with only ${coverage.observationPoints} observation point(s).`,
          artifactId: artifact.id,
        });
      }
    }
  }

  return findings;
}
