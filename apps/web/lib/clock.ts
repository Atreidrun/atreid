// In dummy mode "now" is frozen at the demo time unless ?demoTime= moves it (docs/11 section 3.1).
import { DEMO_NOW } from "@atreid/shared";

export function nowFor(dataMode: "dummy" | "live", demoTime?: string | null): number {
  if (dataMode === "live") return Date.now();
  if (demoTime && !Number.isNaN(Date.parse(demoTime))) return Date.parse(demoTime);
  return Date.parse(DEMO_NOW);
}
