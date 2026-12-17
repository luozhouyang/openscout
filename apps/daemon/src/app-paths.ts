import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { defaultUserDataDir } from './config.ts';

export interface AppPaths {
  userData: string;
  database: string;
  files: string;
  images: string;
  exports: string;
  reports: string;
  attachments: string;
  logs: string;
  cache: string;
  skills: string;
}

/** Creates the local data layout. Every directory is created recursively. */
export function createAppPaths(userData: string = defaultUserDataDir()): AppPaths {
  const database = join(userData, 'database');
  const files = join(userData, 'files');
  const paths: AppPaths = {
    userData,
    database,
    files,
    images: join(files, 'product-images'),
    exports: join(files, 'exports'),
    reports: join(files, 'reports'),
    attachments: join(files, 'attachments'),
    logs: join(userData, 'logs'),
    cache: join(userData, 'cache'),
    skills: join(userData, 'skills'),
  };

  for (const directory of [
    paths.database,
    join(paths.database, 'backups'),
    paths.files,
    paths.images,
    paths.exports,
    paths.reports,
    paths.attachments,
    paths.logs,
    paths.cache,
    paths.skills,
  ]) {
    mkdirSync(directory, { recursive: true });
  }

  return paths;
}
