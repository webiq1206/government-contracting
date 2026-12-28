"use client";

import { useRef, useState } from "react";
import { compareQuotes, type QuotePair } from "@/lib/marketing/quote-comparison";
import { marketingEvent } from "@/lib/client/marketing-event";
import "./quote-comparison.css";

const blank = { a: { base: "", extra: "" }, b: { base: "", extra: "" }, matched: false };
const format = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = (value: number) => format.format(value / 100);

export function QuoteComparison() {
  const [pair, setPair] = useState<QuotePair>(blank);
  const recorded = useRef(false);
  const result = compareQuotes(pair);
  function download() {
    if (!result) return;
    const link = document.createElement("a");
    const href = URL.createObjectURL(new Blob([result.csv], { type: "text/csv;charset=utf-8" }));
    link.href = href;
    link.download = "BrostCo-Quote-Comparison.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
    if (!recorded.current) {
      recorded.current = true;
      marketingEvent("tool_completed", { location: "content" });
    }
    marketingEvent("resource_download", { location: "content" });
  }
  return (
    <div className="bco-level" data-clarity-mask="true">
      <p id="level-help">Use US dollars with up to two decimal places. Enter 0 for additions only if nothing is missing. Leave an unknown cost blank. Values stay on this page and clear on refresh.</p>
      <div className="bco-level-pair">
        {(["a", "b"] as const).map(key => (
          <fieldset key={key}>
            <legend>Quote {key.toUpperCase()}</legend>
            {(["base", "extra"] as const).map(field => (
              <label key={field}>
                {field === "base" ? "Quoted price" : "Confirmed cost of excluded work"}
                <input type="text" inputMode="decimal" autoComplete="off" maxLength={16}
                  aria-describedby="level-help" value={pair[key][field]}
                  placeholder={field === "base" ? "Base price" : "Additional cost"}
                  onChange={event => {
                    const value = event.currentTarget.value;
                    setPair(old => ({ ...old, [key]: { ...old[key], [field]: value }, matched: false }));
                  }} />
              </label>
            ))}
          </fieldset>
        ))}
      </div>
      <label className="bco-level-confirm">
        <input type="checkbox" checked={pair.matched}
          onChange={event => setPair({ ...pair, matched: event.currentTarget.checked })} />
        Both totals cover the same scope, quantities and document revisions.
      </label>
      <div className="bco-level-result" role="status" aria-atomic="true">
        {result ? <>
          <span>Adjusted A <strong>{money(result.left)}</strong></span>
          <span>Adjusted B <strong>{money(result.right)}</strong></span>
          <strong>{result.lower === "tie" ? "Equal adjusted totals" : "Quote " + result.lower + " is lower by " + money(result.difference)}</strong>
        </> : pair.matched ? "Check all four amounts. Prices must exceed zero. Additions must be zero or more. Use up to 10 whole digits and two decimal places." : "Enter both prices and additions, then confirm matching scope to compare."}
      </div>
      <div className="bco-level-actions">
        <button type="button" className="bco-button" disabled={!result} onClick={download}>Download comparison CSV</button>
        <button type="button" className="bco-button bco-button-secondary" onClick={() => { setPair(blank); recorded.current = false; }}>Clear amounts</button>
      </div>
    </div>
  );
}
