import { notFound } from "next/navigation";
import { answerReplay, replayCopy as k, type ReplayView } from "@atreid/shared";
import { PageHeader } from "@/components/ui/primitives";
import { ReplayGame } from "@/components/replay/ReplayGame";
import { resultText, sharedResult } from "@/components/replay/text";
import { DATA_MODE } from "@/lib/data";
import { liveClientConfig } from "@/lib/liveConfig";
import { replayCase } from "@/lib/replays";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ hash: string }>; searchParams: Promise<{ a?: string | string[] }> };
const one = (a: string | string[] | undefined) => (typeof a === "string" ? a : undefined);

export async function generateMetadata({ params, searchParams }: Props) {
  const { hash } = await params;
  const c = await replayCase(hash);
  if (!c) return { title: "Not found" };
  const r = sharedResult(c, one((await searchParams).a));
  const title = k.title;
  const description = `${r ? `${k.challenge(`they ${resultText(r)}`)} ` : `${k.desc[c.source]} `}${k.notReal}`;
  const images = [{ url: `/api/og/replay/${hash}${r ? `?a=${r.actions}` : ""}`, width: 1200, height: 630, alt: title }];
  return { title, description, openGraph: { title, description, images }, twitter: { card: "summary_large_image", title, description, images } };
}

export default async function ReplayPage({ params, searchParams }: Props) {
  const c = await replayCase((await params).hash);
  if (!c) notFound();
  const r = sharedResult(c, one((await searchParams).a));
  return (
    <div className="page">
      <PageHeader eyebrow={k.notReal} title={<>{k.title}</>} desc={k.desc[c.source]} extra={<span className="pill p-mu">{k.source[c.source]}</span>} />
      {r ? <p className="help" data-testid="replay-challenge"><span>{k.challenge(`they ${resultText(r)}`)}</span></p> : null}
      <ReplayGame first={answerReplay(c, "") as ReplayView} cfg={DATA_MODE === "live" ? liveClientConfig() : null} />
    </div>
  );
}
