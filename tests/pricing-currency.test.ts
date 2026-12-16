import { expect, it } from "vitest";
import { bidForTargetMargin, bidFromMarkup, offerLineItems } from "@/lib/domain/pricing";

it("rounds exact half-cent bids up and respects neighboring cents", () => {
  expect(bidForTargetMargin(216549.78, 20)).toBe(270687.23);
  expect(bidFromMarkup(1347224.70, 15)).toBe(1549308.41);
  expect(bidForTargetMargin(216549.77, 20)).toBe(270687.21);
  expect(bidForTargetMargin(216549.79, 20)).toBe(270687.24);
  expect(bidForTargetMargin(25, 100)).toBe(Infinity);
  expect(bidForTargetMargin(25, 125)).toBe(Infinity);
  expect(bidFromMarkup(10, -5)).toBe(9.5);
  expect(bidFromMarkup(0, 12.5)).toBe(0);
  expect(bidForTargetMargin(875, 12.5)).toBe(1000);
  expect(bidFromMarkup(100, 12.35)).toBe(112.35);
});

it("matches independently rounded cent totals and preserves every offer total", () => {
  let seed = 23781;
  const next = () => (seed = (seed * 48271) % 2147483647);
  const rates = [5,10,15,18,20,22,25,30,35,40,50];
  const mismatches = [0,0,0];
  for (let i = 0; i < 10000; i++) {
    const cost = 10000 + (next() % 200000000);
    const margin = rates[next() % rates.length];
    const markup = next() % 76;
    // Safe integers, with the percentage expressed in whole percentage points.
    const expected = Math.floor((cost * 200 + 100 - margin) / (2 * (100 - margin)));
    const quote = bidForTargetMargin(cost / 100, margin);
    if (Math.round(quote * 100) !== expected) mismatches[0]++;
    if (Math.round(bidFromMarkup(cost / 100, markup) * 100) !== Math.floor((cost * (100 + markup) + 50) / 100)) mismatches[1]++;
    const rows = Array.from({length: 1 + next() % 25}, (_, j) => ({ label: String(j), amount: 100 + next() % 20000 }));
    const total = offerLineItems(rows, quote).reduce((sum, line) => sum + Math.round(line.amount * 100), 0);
    if (total !== expected) mismatches[2]++;
  }
  expect(mismatches).toEqual([0,0,0]);
});
