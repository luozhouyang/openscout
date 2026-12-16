export const CONTRACT_VERSION = 1;

export function isCompatibleContractVersion(version: number): boolean {
  return Number.isInteger(version) && version === CONTRACT_VERSION;
}
