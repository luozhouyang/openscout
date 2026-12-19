import { Button } from '@openscout/ui/components/button';
import { useId, useCallback, useState, type ReactElement } from 'react';

import { SelectField } from '../../../components/select-field';
import { useT } from '../../../i18n';

export const OPS_PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;
export const OPS_DEFAULT_PAGE_SIZE = 20;

export interface OpsPaginationProps {
  /** Current page number, 1-based. */
  page: number;
  pageSize: number;
  total?: number;
  hasPrevious: boolean;
  hasNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  onPageSizeChange: (pageSize: number) => void;
}

export function OpsPagination({
  page,
  pageSize,
  total,
  hasPrevious,
  hasNext,
  onPrevious,
  onNext,
  onPageSizeChange,
}: OpsPaginationProps): ReactElement {
  const t = useT();
  const pageSizeId = useId();
  const pageSizeOptions = OPS_PAGE_SIZE_OPTIONS.map((size) => ({
    value: String(size),
    label: String(size),
  }));

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-36">
          <SelectField
            id={pageSizeId}
            label={t('ops.pagination.pageSize')}
            value={String(pageSize)}
            options={pageSizeOptions}
            onValueChange={(value) => onPageSizeChange(Number(value))}
          />
        </div>
        {total === undefined ? null : (
          <span className="text-sm text-muted-foreground">
            {t('ops.pagination.total', { total })}
          </span>
        )}
      </div>
      <div className="flex items-center gap-2">
        <span className="text-sm text-muted-foreground">{t('ops.pagination.page', { page })}</span>
        <Button variant="outline" size="sm" disabled={!hasPrevious} onClick={onPrevious}>
          {t('ops.pagination.previous')}
        </Button>
        <Button variant="outline" size="sm" disabled={!hasNext} onClick={onNext}>
          {t('ops.pagination.next')}
        </Button>
      </div>
    </div>
  );
}

export interface CursorPager {
  page: number;
  pageSize: number;
  cursor: string | undefined;
  canGoPrevious: boolean;
  reset: () => void;
  goPrevious: () => void;
  goNext: (nextCursor: string) => void;
  setPageSize: (pageSize: number) => void;
}

export function useCursorPager(initialPageSize: number = OPS_DEFAULT_PAGE_SIZE): CursorPager {
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const [pageSize, setPageSizeState] = useState(initialPageSize);

  const cursor = cursors[cursors.length - 1];
  const page = cursors.length;
  const canGoPrevious = cursors.length > 1;

  const reset = useCallback(() => {
    setCursors([undefined]);
  }, []);

  const goPrevious = useCallback(() => {
    setCursors((previous) => (previous.length > 1 ? previous.slice(0, -1) : previous));
  }, []);

  const goNext = useCallback((nextCursor: string) => {
    setCursors((previous) => [...previous, nextCursor]);
  }, []);

  const setPageSize = useCallback((nextPageSize: number) => {
    setPageSizeState(nextPageSize);
    setCursors([undefined]);
  }, []);

  return {
    page,
    pageSize,
    cursor,
    canGoPrevious,
    reset,
    goPrevious,
    goNext,
    setPageSize,
  };
}
