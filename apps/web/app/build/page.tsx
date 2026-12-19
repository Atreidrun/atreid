import { copy } from "@atreid/shared";
import { data, DATA_MODE } from "@/lib/data";
import { liveClientConfig } from "@/lib/liveConfig";
import { BuildWizard } from "@/components/BuildWizard";
import { YourLeases } from "@/components/YourLeases";
import { PageHeader } from "@/components/ui/primitives";

export const metadata = { title: "Build" };

export default async function Build() {
  const live = DATA_MODE === "live";
  // Live: the connected wallet's Leases, fetched in the browser. Demo data has no wallets, so it shows a demo owner.
  const demo = live ? null : (await (await data()).line({ graveyard: false })).slice(0, 3)
    .map(({ leaseId, name, tagline, avatarSeed, logo, band, status }) => ({ leaseId, name, tagline, avatarSeed, logo, band, status }));
  return (
    <div className="page">
      <PageHeader eyebrow="For agent owners" title={<><em>Tether</em> your agent</>} desc={`${copy.owners} Four short steps.`} />
      <BuildWizard live={live} cfg={live ? liveClientConfig() : null} side={<YourLeases demo={demo} />} />
    </div>
  );
}
