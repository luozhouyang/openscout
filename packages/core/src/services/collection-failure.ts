import type { CollectionFailure, CollectionFailureKind } from '@product-scout/contracts';
import {
  classifyTaskFailureCode,
  toTaskFailure,
  type TaskFailureContext,
} from '@product-scout/task-engine';

/** Classify a collection failure code using the shared task retry taxonomy. */
export function classifyCollectionFailureCode(code: string): CollectionFailureKind {
  return classifyTaskFailureCode(code);
}

/**
 * Normalize an error-like value into the collection failure contract. The
 * generic task engine produces a structurally identical TaskFailure.
 */
export function toCollectionFailure(
  error: unknown,
  context: TaskFailureContext = {},
): CollectionFailure {
  return toTaskFailure(error, context);
}
