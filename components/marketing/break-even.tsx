"use client";

import { useState } from "react";
import { estimateMonthlyValue } from "@/lib/domain/marketing-cost";

export function BreakEven({ subscription }: { subscription: number }) {
  const [hourly, setHourly] = useState("");
  const [service, setService] = useState("");
  const result =
    hourly && service && Number(hourly) >= 0.01
      ? estimateMonthlyValue({
          bids: 0,
          hours: 0,
          subscription,
          hourlyCost: Number(hourly),
          serviceCost: Number(service),
        })
      : null;
  const hours = result?.breakEvenHours;
  return (
    <details className="bco-break-even" data-clarity-mask="true">
      <summary>How many hours would cover the cost?</summary>
      <p>
        Use the monthly price above and your own estimates. Include usage fees.
        Excludes taxes and setup.
      </p>
      <label>
        Team cost per hour ($)
        <input
          type="number"
          min="0.01"
          step="any"
          inputMode="decimal"
          value={hourly}
          onChange={(event) => setHourly(event.currentTarget.value)}
        />
      </label>
      <label>
        Monthly service costs ($)
        <input
          type="number"
          min="0"
          step="any"
          inputMode="decimal"
          placeholder="Enter 0 if none"
          value={service}
          onChange={(event) => setService(event.currentTarget.value)}
        />
      </label>
      <p role="status" aria-atomic="true">
        {hours != null && Number.isFinite(hours * 10) ? (
          <>
            You’d need to save{" "}
            <strong>
              {(Math.ceil(hours * 10) / 10).toLocaleString("en-US")} hours per
              month
            </strong>{" "}
            to cover the cost. Rounded up to the nearest tenth of an hour.
          </>
        ) : (
          "Enter a positive hourly cost and zero or more for services."
        )}
      </p>
      <a href="/pricing-guide#value" className="bco-text-link">
        Compare standard plan costs
      </a>
    </details>
  );
}
