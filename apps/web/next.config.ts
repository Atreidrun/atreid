import type { NextConfig } from "next";

// Live mode never shows a site without real contracts behind it: the build fails if the chain or the core addresses are missing.
if (process.env.DATA_MODE === "live") {
  const contracts = JSON.parse(process.env.CONTRACTS_JSON ?? "{}") as Record<string, string>;
  const missing = ["ShieldedPool", "AnchorVault", "LeaseRegistry"].filter((k) => !/^0x[0-9a-fA-F]{40}$/.test(contracts[k] ?? ""));
  if (!process.env.CHAIN_ID || missing.length) throw new Error(`DATA_MODE=live needs CHAIN_ID and CONTRACTS_JSON with ${missing.join(", ") || "valid addresses"}`);
}

const config: NextConfig = {
  transpilePackages: ["@atreid/shared", "@atreid/veil"],
  poweredByHeader: false,
  agentRules: false,
  // Pages renamed on 2026-12-18; old links keep working.
  async redirects() {
    return [
      { source: "/orders", destination: "/tripline", permanent: true },
      { source: "/handshake", destination: "/hail", permanent: true },
      { source: "/logbook", destination: "/log", permanent: true },
      { source: "/bulkheads", destination: "/holds", permanent: true },
      { source: "/tranches", destination: "/decks", permanent: true },
      { source: "/yield", destination: "/currents", permanent: true },
      { source: "/equity", destination: "/crew", permanent: true },
      { source: "/hedge", destination: "/ebb", permanent: true },
      { source: "/graveyard", destination: "/wrecks", permanent: true },
      { source: "/tension/queue", destination: "/dock", permanent: true },
    ];
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default config;
