// What an agent saw when it decided (docs/20 section 3.3). The Helm writes this into the sealed Logbook entry, so a
// book that opens later can be replayed. Amounts are decimal strings: units for balances and debt, WAD for tension.
import { z } from "zod";

const Uint = z.string().regex(/^\d{1,78}$/);

export const CaseInputsSchema = z.strictObject({
  v: z.literal(1),
  epoch: Uint, // PriceEpochs ID, so prices can be checked onchain
  tide: z.union([z.literal(0), z.literal(1), z.literal(2)]), // MarketCalendar.State: open, pre close, closed
  balances: z.array(z.tuple([z.number().int().min(0).max(31), Uint])).max(32), // slots with a balance, cash (slot 0) included
  debtUsdg: Uint,
  tensionWad: Uint,
});
export type CaseInputs = z.infer<typeof CaseInputsSchema>;

/** Builds the record from what the agent has in hand. Empty slots are left out. */
export function caseInputs(o: { epoch: bigint; tide: 0 | 1 | 2; balances: readonly bigint[]; debtUsdg: bigint; tensionWad: bigint }): CaseInputs {
  const balances: [number, string][] = [];
  o.balances.forEach((b, slot) => { if (b > 0n) balances.push([slot, b.toString()]); });
  return CaseInputsSchema.parse({ v: 1, epoch: o.epoch.toString(), tide: o.tide, balances, debtUsdg: o.debtUsdg.toString(), tensionWad: o.tensionWad.toString() });
}

/** Reads the `inputs` of an opened entry. Older entries hold something else and give null. */
export function parseCaseInputs(x: unknown): CaseInputs | null {
  const r = CaseInputsSchema.safeParse(x);
  return r.success ? r.data : null;
}
