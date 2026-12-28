import { describe, expect, it } from "vitest";
import { compareQuotes } from "@/lib/marketing/quote-comparison";

const pair = { a: { base: "18,400", extra: "1,200" }, b: { base: "19100", extra: "0" }, matched: true };
describe("subcontractor quote comparison", () => {
  it("prices exclusions in cents and exports numeric cells only", () => {
    const result = compareQuotes(pair);
    expect(result).toMatchObject({ left: 1960000, right: 1910000, difference: 50000, lower: "B" });
    expect(result?.csv.split("\r\n").slice(1)).toEqual(["A,18400.00,1200.00,19600.00","B,19100.00,0.00,19100.00"]);
  });
  it("holds unmatched scope and incomplete or invalid costs", () => {
    expect(compareQuotes({ ...pair, matched: false })).toBeNull();
    expect(compareQuotes({ ...pair, a: { base: "0", extra: "1" } })).toBeNull();
    for (const extra of ["", " ", "?", "0.005", "1,2", "=2+4", "1e4", "NaN", "-30", "10000000000"]) {
      expect(compareQuotes({ ...pair, b: { ...pair.b, extra } })).toBeNull();
    }
  });
  it("preserves exact ties and penny differences", () => {
    const a = { base: "0.10", extra: "0.20" };
    expect(compareQuotes({ ...pair, a, b: { base: "0.30", extra: "0" } })?.lower).toBe("tie");
    expect(compareQuotes({ ...pair, a, b: { base: "0.31", extra: "0" } })).toMatchObject({ difference: 1, lower: "A" });
  });
});
