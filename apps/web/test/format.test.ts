import { describe, expect, it } from "vitest";
import { formatUnits, pct, usdg, duration } from "../lib/format";

describe("format", () => {
  it("formats bigint units", () => {
    expect(formatUnits(1234567890n, 6)).toBe("1,234.56");
    expect(usdg("412380000000")).toBe("412,380 USDG");
  });
  it("caps tension display", () => {
    expect(pct(10n ** 19n)).toBe("999%+");
    expect(pct(547112462006079028n)).toBe("54.7%");
  });
  it("durations", () => {
    expect(duration(80 * 60_000)).toBe("1h 20m");
    expect(duration(8 * 60_000)).toBe("8m");
  });
});
