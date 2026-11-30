import type { AppUser } from "./types";

const leagueHub = {
  id: "league-hub",
  name: "League Hub",
  title: "League Hub Admin",
  description: "League Hub admin operations dashboard",
  icon: "/league-hub-icon.png"
} as const;

const brands = {
  hsl: {
    id: "hsl",
    orgId: "silent-ice-hsl",
    name: "HSL Portal",
    title: "HSL Portal",
    description: "Hockey Super League administration portal",
    icon: "/portal-hsl.png"
  },
  fsl: {
    id: "fsl",
    orgId: "silent-ice-fsl",
    name: "FSL Portal",
    title: "FSL Portal",
    description: "Female Super League administration portal",
    icon: "/portal-fsl.png"
  }
} as const;

export type LeaguePortalBrand = keyof typeof brands;
export type LeaguePortalScope = { orgId: string; brandId: LeaguePortalBrand };

export type PortalConfig =
  | { kind: "central"; brand: typeof leagueHub }
  | { kind: "league"; brand: typeof brands[LeaguePortalBrand]; orgId: string }
  | { kind: "invalid"; brand: typeof leagueHub };

export function resolvePortalConfig(brand?: string, orgId?: string): PortalConfig {
  if (!brand && !orgId) return { kind: "central", brand: leagueHub };
  if ((brand === "hsl" || brand === "fsl") && orgId === brands[brand].orgId) {
    return { kind: "league", brand: brands[brand], orgId };
  }
  return { kind: "invalid", brand: leagueHub };
}

export function isBrandedPortalOrgId(orgId: string): boolean {
  return orgId === brands.hsl.orgId || orgId === brands.fsl.orgId;
}

export const portalConfig = resolvePortalConfig(
  process.env.NEXT_PUBLIC_PORTAL_BRAND,
  process.env.NEXT_PUBLIC_PORTAL_ORG_ID
);

export function canEnterLeaguePortal(user: AppUser, orgId: string): boolean {
  if (!user.isActive) return false;
  if (user.role === "platformOwner") return true;
  return user.orgId === orgId && (user.role === "superAdmin" || user.role === "managerAdmin");
}
