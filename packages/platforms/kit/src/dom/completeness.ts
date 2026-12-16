/**
 * Field-level completeness for extraction results.
 *
 * Completeness is the fraction of required fields that the adapter actually
 * observed. It is computed from required/present counts, never from defaults,
 * so a page with missing values cannot report a complete extraction.
 */
export function completeness(required: number, present: number): number {
  if (required === 0) return 0;
  return Math.min(1, present / required);
}

export interface FieldTally {
  required: number;
  present: number;
}

/** Counts non-undefined, non-null, non-nan values as present. */
export function tally(values: readonly unknown[]): FieldTally {
  const present = values.filter((value) => {
    if (value === undefined || value === null) {
      return false;
    }
    if (typeof value === 'number') {
      return Number.isFinite(value);
    }
    if (typeof value === 'string') {
      return value.trim().length > 0;
    }
    if (Array.isArray(value)) {
      return value.length > 0;
    }
    return true;
  }).length;

  return { required: values.length, present };
}

/** Merges tallies so an adapter can aggregate across many result cards. */
export function mergeTallies(tallies: readonly FieldTally[]): FieldTally {
  return tallies.reduce<FieldTally>(
    (total, next) => ({
      required: total.required + next.required,
      present: total.present + next.present,
    }),
    { required: 0, present: 0 },
  );
}
