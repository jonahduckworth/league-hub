import type { Metadata } from "next";
import { portalConfig } from "@/lib/portal-brand";
import "./globals.css";

if (portalConfig.kind === "invalid") {
  throw new Error("NEXT_PUBLIC_PORTAL_BRAND and NEXT_PUBLIC_PORTAL_ORG_ID must match a configured league portal.");
}

const { brand } = portalConfig;

export const metadata: Metadata = {
  title: brand.title,
  description: brand.description,
  icons: {
    icon: brand.id === "league-hub"
      ? [{ url: "/icon.svg", type: "image/svg+xml" }, { url: brand.icon, type: "image/png" }]
      : [{ url: brand.icon, type: "image/png" }],
    apple: brand.icon
  }
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-portal-brand={brand.id}>
      <body>{children}</body>
    </html>
  );
}
