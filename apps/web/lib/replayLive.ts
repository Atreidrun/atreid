// Live replay cases (docs/20 section 3.4), built on the server from the chain each time the cache expires. Only public
// data goes in: entries, the published log key, price epochs, parameters. A book opened by its owner also needs the
// owner's PublishCase signature, listed in REPLAY_CASES_JSON as [{"leaseId":"1","head":"0x..","count":12,"signature":"0x.."}].
// Books opened by the veil come with the first revealed testnet Lease: their balances must be checked against the notes.
import "server-only";
import { recoverTypedDataAddress, type Address, type Hex } from "viem";
import { z } from "zod";
import {
  PUBLISH_CASE_TYPES, buildCase, decryptLogEntry, leaseRegistryAbi, logbookAbi, priceEpochsAbi, publishCaseDomain, riskEngineAbi,
  type CaseAsset, type ChainEpoch, type LogPlain, type ReplayCase,
} from "@atreid/shared";
import { CHAIN_ID } from "@/components/addons/data";
import { agentLayerConfig, agentLayerMode, logbookScan } from "@/components/agentlayer/data";
import { addrs, cached, read } from "./liveCore";
import { data } from "./data";

const Consent = z.strictObject({ leaseId: z.string().regex(/^\d{1,30}$/), head: z.string().regex(/^0x[0-9a-fA-F]{64}$/), count: z.number().int().positive(), signature: z.string().regex(/^0x([0-9a-fA-F]{2})+$/) });
type Consent = z.infer<typeof Consent>;

export function consentsFrom(raw: string | undefined): Consent[] {
  try {
    const r = z.array(Consent).max(50).safeParse(JSON.parse(raw ?? "[]"));
    if (!r.success) console.error("REPLAY_CASES_JSON is not a list of consents");
    return r.success ? r.data : [];
  } catch {
    console.error("REPLAY_CASES_JSON is not JSON");
    return [];
  }
}

export async function liveCases(): Promise<ReplayCase[]> {
  const logbook = agentLayerConfig().addresses.Logbook;
  const consents = consentsFrom(process.env.REPLAY_CASES_JSON);
  if (agentLayerMode() !== "live" || !logbook || !consents.length) return [];
  return cached("replay:cases", 600_000, async () => {
    // One bad book must not hide the others.
    const built = await Promise.all(consents.map((c) => build(logbook, c).catch((e) => `error: ${(e as Error).message.slice(0, 160)}`)));
    return built.filter((b, i): b is ReplayCase => {
      if (typeof b !== "string") return true;
      console.error(`replay case for Lease ${consents[i]!.leaseId} left out: ${b}`);
      return false;
    });
  });
}

async function build(logbook: Address, c: Consent): Promise<ReplayCase | string> {
  const leaseId = BigInt(c.leaseId);
  const [owner, book] = await Promise.all([
    read<Address>(addrs.LeaseRegistry, leaseRegistryAbi, "ownerOf", [leaseId]),
    read<{ logKey: Hex; count: bigint }>(logbook, logbookAbi, "book", [leaseId]),
  ]);
  const signer = await recoverTypedDataAddress({
    domain: publishCaseDomain(CHAIN_ID, logbook), types: PUBLISH_CASE_TYPES, primaryType: "PublishCase",
    message: { leaseId, head: c.head as Hex, count: BigInt(c.count) }, signature: c.signature as Hex,
  });
  if (signer.toLowerCase() !== owner.toLowerCase()) return "the consent is not signed by the Lease owner";
  if (BigInt(book.logKey) === 0n) return "the book is still sealed";
  const logs = (await logbookScan(leaseId)).slice(0, c.count);
  if (logs.length !== c.count) return "the book is shorter than the consent says";
  const entries = await Promise.all(logs.map(async (l) => ({
    index: l.index, entry: l.entry,
    // An entry nobody can read still counts in the hash chain; it carries no decision.
    plain: await decryptLogEntry(book.logKey, leaseId, l.entry).catch((): LogPlain => ({ v: 1, t: Number(l.at), kind: "note", reason: "" })),
  })));
  const [epochs, assets, moveBps, d] = await Promise.all([readEpochs(), readAssets(), read<number>(addrs.PriceEpochs, priceEpochsAbi, "epochMoveBps"), data()]);
  const name = (await d.lease(c.leaseId))?.name ?? `Lease ${c.leaseId}`;
  const r = buildCase({
    source: "owner", leaseId, agentName: name, entries, head: c.head as Hex, epochs, assets, epochMoveBps: Number(moveBps),
    endAt: logs[logs.length - 1]!.at, ending: "The owner opened this book and agreed to publish it as a replay.",
  });
  return r.ok ? r.case : r.why;
}

type RawEpoch = { openedAt: bigint; sessionState: number; closedAfterGrace: boolean; prices: readonly bigint[] };
const MAX_EPOCHS = 2_000;

/** Epochs never change once written, so each is read once per process, except the newest list length. */
const epochMemo = new Map<bigint, ChainEpoch>();
async function readEpochs(): Promise<ChainEpoch[]> {
  const n = await read<bigint>(addrs.PriceEpochs, priceEpochsAbi, "count");
  const ids = Array.from({ length: Math.min(Number(n), MAX_EPOCHS) }, (_, i) => n - 1n - BigInt(i)).reverse();
  for (let i = 0; i < ids.length; i += 50) {
    await Promise.all(ids.slice(i, i + 50).filter((id) => !epochMemo.has(id)).map(async (id) => {
      const e = await read<RawEpoch>(addrs.PriceEpochs, priceEpochsAbi, "epoch", [id]);
      epochMemo.set(id, { id, openedAt: e.openedAt, sessionState: Number(e.sessionState), closedAfterGrace: e.closedAfterGrace, prices: e.prices });
    }));
  }
  return ids.map((id) => epochMemo.get(id)!);
}

async function readAssets(): Promise<CaseAsset[]> {
  const tickers = new Map((await (await data()).assets()).map((a) => [a.slot, a.ticker]));
  const n = Number(await read<bigint>(addrs.RiskEngine, riskEngineAbi, "assetCount"));
  return Promise.all(Array.from({ length: n }, async (_, i) => {
    const asset = await read<Address>(addrs.RiskEngine, riskEngineAbi, "assets", [BigInt(i)]);
    const [, slot, decimals, ltvOpenBps, ltvClosedBps, ltOpenBps, ltClosedBps] = await read<readonly [boolean, number, number, number, number, number, number]>(addrs.RiskEngine, riskEngineAbi, "params", [asset]);
    return { slot, ticker: tickers.get(slot) ?? `slot ${slot}`, decimals, ltvOpenBps, ltvClosedBps, ltOpenBps, ltClosedBps };
  }));
}
