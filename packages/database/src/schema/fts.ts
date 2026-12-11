/**
 * FTS5 virtual tables are created by hand-written SQL in
 * `src/migrations/0001_fts.sql` because drizzle-kit does not model SQLite
 * virtual tables or triggers. This module describes the indexes so the
 * repository layer can build safe `MATCH` queries without embedding table
 * knowledge in every caller.
 */
export const ftsTables = {
  listing: {
    index: 'listing_fts',
    sourceTable: 'platform_listings',
    idColumn: 'id',
    columns: ['title', 'description'],
    snippetColumn: 'title',
  },
  review: {
    index: 'review_fts',
    sourceTable: 'reviews',
    idColumn: 'id',
    columns: ['content'],
    snippetColumn: 'content',
  },
  seller: {
    index: 'seller_fts',
    sourceTable: 'sellers',
    idColumn: 'id',
    columns: ['name'],
    snippetColumn: 'name',
  },
  niche: {
    index: 'niche_fts',
    sourceTable: 'niches',
    idColumn: 'id',
    columns: ['name', 'description'],
    snippetColumn: 'name',
  },
  keyword: {
    index: 'keyword_fts',
    sourceTable: 'keywords',
    idColumn: 'id',
    columns: ['term'],
    snippetColumn: 'term',
  },
  socialPost: {
    index: 'social_post_fts',
    sourceTable: 'social_posts',
    idColumn: 'id',
    columns: ['title', 'text'],
    snippetColumn: 'title',
  },
  socialComment: {
    index: 'social_comment_fts',
    sourceTable: 'social_comments',
    idColumn: 'id',
    columns: ['text'],
    snippetColumn: 'text',
  },
} as const;

export type FtsTableName = keyof typeof ftsTables;

export type FtsTableConfig = (typeof ftsTables)[FtsTableName];

export const ftsTableNames = Object.keys(ftsTables) as FtsTableName[];

/**
 * Turn free-form user input into a safe FTS5 query. Every token is quoted
 * (implicit AND), which stops FTS operators and punctuation from being
 * interpreted as syntax.
 */
export function escapeFtsQuery(input: string): string {
  const tokens = input.match(/"[^"]*"|\S+/g) ?? [];
  const quoted = tokens
    .map((token) => {
      const bare = token.replace(/^"|"$/g, '').replace(/"/g, '""').trim();
      return bare.length > 0 ? `"${bare}"` : undefined;
    })
    .filter((token): token is string => token !== undefined);

  return quoted.join(' ');
}
