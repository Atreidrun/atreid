import { PageHeader, ButtonLink, Horizon } from "@/components/ui/primitives";

export default function NotFound() {
  return (
    <div className="page" style={{ padding: "40px 0" }}>
      <PageHeader eyebrow="404" title={<>Not <em>found</em></>} desc="That page or Lease does not exist." />
      <Horizon w={80} />
      <div style={{ marginTop: 24 }}><ButtonLink href="/line" arrow>Back to the Line</ButtonLink></div>
    </div>
  );
}
