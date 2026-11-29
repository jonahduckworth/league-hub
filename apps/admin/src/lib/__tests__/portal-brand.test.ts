import { describe, expect, it } from "vitest";
import { resolvePortalConfig } from "../portal-brand";

describe("portal build configuration", () => {
  it("keeps the existing admin build when both portal variables are empty", () => {
    expect(resolvePortalConfig("", "")).toMatchObject({ kind: "central", brand: { name: "League Hub" } });
  });

  it.each([
    ["hsl", "HSL Portal", "silent-ice-hsl"],
    ["fsl", "FSL Portal", "silent-ice-fsl"]
  ])("pins %s to its named organization, icon and brand", (slug, name, orgId) => {
    expect(resolvePortalConfig(slug, orgId)).toMatchObject({
      kind: "league",
      brand: { name, icon: `/portal-${slug}.png` },
      orgId
    });
  });

  it.each([
    ["hsl", ""],
    ["", "silent-ice-fsl"],
    ["hsl", "silent-ice-fsl"],
    ["fsl", "silent-ice-hsl"],
    ["hsl", "https://example.com"],
    ["other", "silent-ice-hsl"]
  ])("rejects incomplete or mismatched brand settings (%s, %s)", (slug, orgId) => {
    expect(resolvePortalConfig(slug, orgId).kind).toBe("invalid");
  });
});
