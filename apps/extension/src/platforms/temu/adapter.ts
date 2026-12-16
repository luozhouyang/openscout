import type { PlatformAdapter } from '@product-scout/contracts';
export * from './page.ts';
export { TEMU_MANIFEST } from './manifest.ts';
import { TEMU_MANIFEST } from './manifest.ts';
import { temuAdapter as baseAdapter } from './page.ts';
import { temuPageDriver } from './task-body.ts';
export * from './task-body.ts';
const driver = temuPageDriver;
export const platformAdapter = Object.assign(
  Object.create(Object.getPrototypeOf(baseAdapter)) as PlatformAdapter,
  baseAdapter,
  { manifest: TEMU_MANIFEST, operations: driver.operations, execute: driver.execute.bind(driver) },
);
export default platformAdapter;
