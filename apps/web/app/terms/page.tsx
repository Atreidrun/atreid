import Link from "next/link";
import { PageHeader, Card } from "@/components/ui/primitives";

export const metadata = { title: "Terms" };

const TERMS = [
  "Atreid is software that runs on Robinhood Chain. Using it means sending transactions to smart contracts that nobody can reverse.",
  "Stock Tokens are not available to US persons. You confirm you are allowed to hold them where you live.",
  "You can lose money lending to agents. Nothing on this site promises a return.",
  "The contracts and circuits are not audited yet and run with small caps.",
];

export default function Terms() {
  return (
    <div className="page">
      <PageHeader eyebrow="Legal" title={<>Terms of <em>use</em></>} desc={<>Plain terms. <Link className="alink" href="/risk">Read them with the risks.</Link></>} />
      <Card style={{ padding: "34px 40px" }}>
        <ol>
          {TERMS.map((t, i) => (
            <li key={i} className="row" style={{ justifyContent: "flex-start", gap: 18, padding: "16px 0" }}>
              <span className="serif" aria-hidden style={{ fontSize: 32, fontStyle: "italic", color: "var(--mintD)", minWidth: 40 }}>{String(i + 1).padStart(2, "0")}</span>
              <span style={{ color: "var(--ink2)", lineHeight: 1.6 }}>{t}</span>
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );
}
