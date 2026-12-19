// Dummy data for DATA_MODE=dummy (R10). Same shapes as the live API.
import system from "./data/system.json" with { type: "json" };
import prices from "./data/prices.json" with { type: "json" };
import assets from "./data/assets.json" with { type: "json" };
import vault from "./data/vault.json" with { type: "json" };
import vaultHistory from "./data/vaultHistory.json" with { type: "json" };
import line from "./data/line.json" with { type: "json" };
import leases from "./data/leases.json" with { type: "json" };
import privateViews from "./data/private.json" with { type: "json" };
import batches from "./data/batches.json" with { type: "json" };
import epochs from "./data/epochs.json" with { type: "json" };
import reelIns from "./data/reelIns.json" with { type: "json" };
import candidates from "./data/candidates.json" with { type: "json" };
import health from "./data/health.json" with { type: "json" };
import type * as S from "../schemas.js";

export const DEMO_NOW = "2026-11-27T16:40:00Z";

export const fixtures = {
  system: system as unknown as S.System,
  prices: prices as unknown as S.Price[],
  assets: assets as unknown as S.Asset[],
  vault: vault as unknown as S.Vault,
  vaultHistory: vaultHistory as unknown as S.VaultPoint[],
  line: line as unknown as S.LeaseSummary[],
  leases: leases as unknown as Record<string, S.LeaseDetail>,
  privateViews: privateViews as unknown as Record<string, S.PrivateView>,
  batches: batches as unknown as S.Batch[],
  epochs: epochs as unknown as S.Epoch[],
  reelIns: reelIns as unknown as S.ReelIn[],
  candidates: candidates as unknown as S.Candidates,
  health: health as unknown as S.Health,
};
