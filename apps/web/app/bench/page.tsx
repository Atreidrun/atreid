import type { Metadata } from "next";
import { copy } from "@atreid/shared";
import { ProvingBench } from "@/components/ProvingBench";
import { PageHeader } from "@/components/ui/primitives";

// docs/18 section 3: proving time per circuit in the browser (bb.js). Not linked from the site.
export const metadata: Metadata = { title: copy.bench.title, robots: { index: false, follow: false } };

export default function Bench() {
  return (
    <div className="page">
      <PageHeader eyebrow="In your browser" title={<>Proving <em>benchmark</em></>} desc={copy.bench.intro} />
      <ProvingBench />
    </div>
  );
}
