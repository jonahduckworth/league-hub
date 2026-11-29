import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./src/app/**/*.{ts,tsx}",
    "./src/components/**/*.{ts,tsx}",
    "./src/lib/**/*.{ts,tsx}"
  ],
  theme: {
    extend: {
      colors: {
        ink: "#101828",
        muted: "#667085",
        shell: "#F3F6FA",
        panel: "#FFFFFF",
        line: "#D8E0EA",
        teal: "rgb(var(--portal-accent) / <alpha-value>)",
        "brand-highlight": "rgb(var(--portal-highlight) / <alpha-value>)",
        "brand-highlight-soft": "rgb(var(--portal-highlight-soft) / <alpha-value>)",
        mint: "#15803D",
        amber: "#A16207",
        coral: "#C2413A",
        grape: "#6941C6",
        navy: "rgb(var(--portal-navy) / <alpha-value>)",
        "navy-soft": "rgb(var(--portal-navy-soft) / <alpha-value>)",
        sky: "#2563EB"
      },
      boxShadow: {
        soft: "0 18px 48px -28px rgba(16, 24, 40, 0.32)",
        card: "0 1px 2px rgba(16, 24, 40, 0.04), 0 12px 32px -20px rgba(16, 24, 40, 0.24)",
        lift: "0 24px 64px -28px rgba(11, 18, 32, 0.38)"
      },
      backgroundImage: {
        "hero-glow": "var(--portal-hero-glow)"
      }
    }
  },
  plugins: []
};

export default config;
