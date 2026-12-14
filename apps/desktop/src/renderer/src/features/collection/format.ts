/** Render an ISO timestamp for the collection workspace without inventing a value. */
export function formatCollectionDate(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}
