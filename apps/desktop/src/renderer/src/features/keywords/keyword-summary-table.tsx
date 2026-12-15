import type { KeywordSummary } from '@product-scout/contracts';
import { Button } from '@product-scout/ui/components/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@product-scout/ui/components/table';

import { useT } from '../../i18n';
import { MISSING_VALUE } from '../products/format';
import { formatList, formatTime, formatUnmeasured } from './format';

export interface KeywordSummaryTableProps {
  rows: readonly KeywordSummary[];
  onOpen: (keyword: KeywordSummary) => void;
}

/** Keyword library table; missing metrics stay unmeasured instead of zero. */
export function KeywordSummaryTable({ rows, onOpen }: KeywordSummaryTableProps) {
  const t = useT();
  return (
    <div className="shrink-0 overflow-hidden rounded-lg border border-border">
      <Table aria-label={t('keywords.table.aria')}>
        <TableHeader>
          <TableRow>
            <TableHead>{t('keywords.table.term')}</TableHead>
            <TableHead>{t('keywords.table.market')}</TableHead>
            <TableHead>{t('keywords.table.platforms')}</TableHead>
            <TableHead className="text-right">{t('keywords.table.snapshots')}</TableHead>
            <TableHead className="text-right">{t('keywords.table.results')}</TableHead>
            <TableHead className="text-right">{t('keywords.table.products')}</TableHead>
            <TableHead className="text-right">{t('keywords.table.bestRank')}</TableHead>
            <TableHead className="text-right">{t('keywords.table.latestSearchVolume')}</TableHead>
            <TableHead className="text-right">{t('keywords.table.latestTrendIndex')}</TableHead>
            <TableHead>{t('keywords.table.latestObservedAt')}</TableHead>
            <TableHead>{t('keywords.table.latestMetricAt')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((keyword) => (
            <TableRow key={keyword.id} className="cursor-pointer" onClick={() => onOpen(keyword)}>
              <TableCell>
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto p-0 font-medium"
                  aria-label={t('keywords.detail.openAria', { term: keyword.term })}
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpen(keyword);
                  }}
                >
                  {keyword.term}
                </Button>
              </TableCell>
              <TableCell>{keyword.marketId ?? MISSING_VALUE}</TableCell>
              <TableCell>{formatList(keyword.platforms)}</TableCell>
              <TableCell className="text-right">{keyword.snapshotCount}</TableCell>
              <TableCell className="text-right">{keyword.resultCount}</TableCell>
              <TableCell className="text-right">{keyword.productCount}</TableCell>
              <TableCell className="text-right">{keyword.bestRank ?? MISSING_VALUE}</TableCell>
              <TableCell className="text-right">
                {formatUnmeasured(t, keyword.latestSearchVolume)}
              </TableCell>
              <TableCell className="text-right">
                {formatUnmeasured(t, keyword.latestTrendIndex)}
              </TableCell>
              <TableCell>{formatTime(keyword.latestObservedAt)}</TableCell>
              <TableCell>{formatTime(keyword.latestMetricAt)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
