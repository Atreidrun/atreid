// Token logos by contract address (apps/web/content/market/logos.json, written by ops/scripts/token-logos.ts). Never
// by ticker: a token that copies a famous name gets a monogram, not the famous logo.
import manifest from "@/content/market/logos.json";

const LOGOS = (manifest as { logos: Record<string, { src: string }> }).logos;

export function logoFor(address: string): string | null {
  return LOGOS[address.toLowerCase()]?.src ?? null;
}
