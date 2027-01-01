/** Money is entered in dollars. Keep all comparisons in integer cents. */
export type Quote = { base: string; extra: string };
export type QuotePair = { a: Quote; b: Quote; matched: boolean };

function cents(value: string): number | null {
  const clean = value.trim();
  // Reject partial numbers, scientific notation, ambiguous grouping and rounding.
  if (!/^(?:\d{1,10}|\d{1,3}(?:,\d{3}){1,3})(?:\.\d{1,2})?$/.test(clean)) return null;
  const [whole, fraction = ""] = clean.replaceAll(",", "").split(".");
  if (whole.length > 10) return null;
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

export function compareQuotes(pair: QuotePair) {
  const a = cents(pair.a.base), b = cents(pair.b.base);
  const ax = cents(pair.a.extra), bx = cents(pair.b.extra);
  if (a === null || a === 0 || b === null || b === 0 || ax === null || bx === null || !pair.matched) return null;
  const left = a + ax, right = b + bx;
  return { left, right, difference: Math.abs(left - right), lower: left === right ? "tie" : left < right ? "A" : "B",
    csv: [
      "Quote,Base USD,Confirmed additions USD,Adjusted USD",
      ...[["A", a, ax, left], ["B", b, bx, right]].map(([name, ...amounts]) =>
        [name, ...amounts.map(n => (Number(n) / 100).toFixed(2))].join(",")),
    ].join("\r\n") };
}
