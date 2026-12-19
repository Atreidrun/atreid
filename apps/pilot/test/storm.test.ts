import { expect, it } from "vitest";
import { stormFrom } from "../src/storm.js";

it("fits the named falls to the rules and leaves unlisted slots empty", () => {
  const d = stormFrom("1:1400,5:380,11:4022", 25);
  expect(d).toHaveLength(32);
  expect([d[0], d[1], d[5], d[11], d[24], d[25]]).toEqual([0, 1400, 1341, 4022, 1341, 0]);
});
it("refuses anything else", () => {
  for (const t of ["", "1", "0:500", "40:500", "1:5%"]) expect(() => stormFrom(t, 25), t).toThrow();
});
