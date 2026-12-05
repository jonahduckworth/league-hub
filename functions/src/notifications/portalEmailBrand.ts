type PortalEmailBrand = {
  name: string;
  origin: string;
  highlight: string;
  button: string;
};

export function portalEmailBrand(orgId: string | undefined): PortalEmailBrand | undefined {
  switch (orgId) {
  case "silent-ice-hsl":
    return {
      name: "HSL Portal",
      origin: "https://hsl.leaguehub.ca",
      highlight: "#ff989a",
      button: "#9e232c",
    };
  case "silent-ice-fsl":
    return {
      name: "FSL Portal",
      origin: "https://fsl.leaguehub.ca",
      highlight: "#ff9db6",
      button: "#a31940",
    };
  default:
    return undefined;
  }
}
