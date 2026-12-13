"use client";

import { useState } from "react";
import Link from "next/link";

const steps = [
  { label: "Match", status: "Fit confirmed", unit: "criteria met",
    rows: ["Facility repairs in scope", "Boise service area", "Site visit available"],
    action: "See how matching works", href: "/platform" },
  { label: "Quotes", status: "Quotes collected", unit: "quotes received",
    rows: ["Electrical", "Painting", "Flooring"],
    action: "Explore quote tracking", href: "/subcontractors" },
  { label: "Review", status: "Checks complete", unit: "checks complete",
    rows: ["Scope and forms", "Amendments", "Final price"],
    action: "Try the compliance matrix", href: "/tools/compliance-matrix" },
];

export function BidPreview() {
  const [step, choose] = useState(0);
  const [checks, setChecks] = useState(() => steps.map(stage => stage.rows.map((_, i) => i < 2)));
  const current = steps[step];
  const done = checks[step].filter(Boolean).length;
  const remaining = current.rows.length - done;
  const percent = Math.round(100 * done / current.rows.length);
  return <aside className="bid-preview" aria-label="Interactive sample opportunity">
    <div className="bid-meta"><span>Sample opportunity</span><span>Boise, ID</span></div>
    <strong className="bid-title">Federal facility repairs</strong>
    <div className="bid-switch" role="group" aria-label="Explore bid stages">
      {steps.map(({ label }, i) => <button key={label} type="button" aria-pressed={step === i}
        onClick={() => choose(i)}>{label}</button>)}
    </div>
    <div aria-live="polite" aria-atomic="true">
      <div className="bid-score">
        <svg viewBox="0 0 80 80" aria-hidden="true">
          <circle cx="40" cy="40" r="34" fill="none" stroke="#d9eae6" strokeWidth="6"/>
          <circle cx="40" cy="40" r="34" fill="none" pathLength="100" strokeDasharray={percent+" 100"} stroke="#0e7774" strokeLinecap="round" strokeWidth="6" transform="rotate(-90 40 40)"/>
          <text x="40" y="47" textAnchor="middle" fontWeight="700" fontSize="19" fill="#102e34">{percent}%</text>
        </svg>
        <div><strong>{remaining ? remaining + " remaining" : current.status}</strong>
          <span>{done} of {current.rows.length} {current.unit}</span></div>
      </div>
    </div>
    <fieldset>
      <legend>Try checking or clearing an item</legend>
      {current.rows.map((row, index) => (
        <label key={row}>
          <input type="checkbox" checked={checks[step][index]}
            onChange={() => setChecks(previous => previous.map((items, i) =>
              i === step ? items.map((value, j) => j === index ? !value : value) : items))}/>
          {row}
        </label>
      ))}
    </fieldset>
    <Link href={current.href}>{current.action} <span aria-hidden="true">→</span></Link>
  </aside>;
}
