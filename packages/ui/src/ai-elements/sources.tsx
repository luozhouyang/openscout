'use client';

import { ArrowUpRightIcon, GlobeIcon } from 'lucide-react';

import { cn } from '@openscout/ui/lib/utils';

export type Source = {
  url: string;
  title?: string;
};

type SourcesProps = {
  sources: Source[];
  className?: string;
};

function sourceLabel(source: Source) {
  if (source.title) return source.title;
  try {
    return new URL(source.url).hostname;
  } catch {
    return source.url;
  }
}

function Sources({ sources, className }: SourcesProps) {
  const unique = Array.from(new Map(sources.map((source) => [source.url, source])).values());

  if (unique.length === 0) return null;

  return (
    <div
      data-slot="sources"
      className={cn('flex flex-wrap items-center gap-2 text-xs text-muted-foreground', className)}
    >
      <GlobeIcon className="size-3.5 shrink-0" aria-hidden="true" />
      <span>
        Used {unique.length} {unique.length === 1 ? 'source' : 'sources'}
      </span>
      <span className="flex flex-wrap items-center gap-1">
        {unique.map((source, index) => (
          <a
            key={source.url}
            href={source.url}
            target="_blank"
            rel="noreferrer"
            title={sourceLabel(source)}
            className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 px-2 py-0.5 font-medium text-foreground transition-colors hover:bg-muted focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            <span>[{index + 1}]</span>
            <span className="max-w-40 truncate">{sourceLabel(source)}</span>
            <ArrowUpRightIcon className="size-3" aria-hidden="true" />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        ))}
      </span>
    </div>
  );
}

export { Sources };
export type { SourcesProps };
