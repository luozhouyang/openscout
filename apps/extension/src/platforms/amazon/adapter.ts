import type { PlatformAdapter } from '@product-scout/contracts';
export * from './page.ts';
export { AMAZON_MANIFEST } from './manifest.ts';
import { AMAZON_MANIFEST } from './manifest.ts';
import { amazonAdapter as baseAdapter } from './page.ts';
import { amazonPageDriver } from './task-body.ts';
export * from './task-body.ts';
const driver = amazonPageDriver;
export const platformAdapter = Object.assign(
  Object.create(Object.getPrototypeOf(baseAdapter)) as PlatformAdapter,
  baseAdapter,
  {
    manifest: AMAZON_MANIFEST,
    operations: driver.operations,
    execute: driver.execute.bind(driver),
  },
);
export default platformAdapter;
