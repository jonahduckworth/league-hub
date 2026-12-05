export const refBuddyPortalOrganizations = {
  "silent-ice-hsl": "hsl",
  "silent-ice-fsl": "fsl",
} as const;

export function isRefBuddyPortalOrganization(orgId: string): boolean {
  return Object.prototype.hasOwnProperty.call(refBuddyPortalOrganizations, orgId);
}
