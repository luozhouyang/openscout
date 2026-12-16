import type { PlatformAdapter } from '@product-scout/contracts';
export * from './page.ts';
export { ETSY_MANIFEST } from './manifest.ts';
import { ETSY_MANIFEST } from './manifest.ts';
import { etsyAdapter as baseAdapter } from './page.ts';
import { etsyPageDriver } from './task-body.ts';
export * from './task-body.ts';
const driver = etsyPageDriver;
export const platformAdapter = Object.assign(
  Object.create(Object.getPrototypeOf(baseAdapter)) as PlatformAdapter,
  baseAdapter,
  { manifest: ETSY_MANIFEST, operations: driver.operations, execute: driver.execute.bind(driver) },
);
export default platformAdapter;
