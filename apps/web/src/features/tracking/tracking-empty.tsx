import type { ReactNode } from 'react';

import { EmptyState } from '../../components/empty-state';

export interface TrackingEmptyProps {
  title: string;
  description: string;
  action?: ReactNode | undefined;
}

/** Empty state for the tracking workspace; never renders an empty table shell. */
export function TrackingEmpty({ title, description, action }: TrackingEmptyProps) {
  return <EmptyState title={title} description={description} action={action} />;
}
