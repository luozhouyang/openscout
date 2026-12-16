import { REDDIT_MANIFEST } from './manifest.ts';
import { createRedditAdapter } from './page.ts';
import { RedditPageDriver } from './task-body.ts';
export { createRedditAdapter, extractRedditDomSnapshot } from './page.ts';
export { REDDIT_MANIFEST } from './manifest.ts';
export * from './task-body.ts';
const driver = new RedditPageDriver();
const base = createRedditAdapter();
export const platformAdapter = Object.assign(base, {
  manifest: REDDIT_MANIFEST,
  operations: driver.operations,
  execute: driver.execute.bind(driver),
});
export default platformAdapter;
