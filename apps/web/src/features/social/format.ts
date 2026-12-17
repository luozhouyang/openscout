/** Render an ISO timestamp for the capture workspace without inventing a value. */
export function formatSocialDate(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}
