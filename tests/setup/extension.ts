import '@testing-library/jest-dom/vitest';
import 'fake-indexeddb/auto';

import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach } from 'vitest';

import { deleteAllDatabases } from '../../apps/extension/src/host/storage/db.ts';

// Extension tests share one jsdom process, so each test starts from an empty
// IndexedDB. `deleteAllDatabases` also closes cached connections first;
// otherwise fake-indexeddb blocks the delete.
beforeEach(async () => {
  await deleteAllDatabases();
});

// Testing Library only auto-registers cleanup when Vitest globals are enabled,
// and this repo imports test APIs explicitly.
afterEach(() => {
  cleanup();
});
