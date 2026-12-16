import { bucketOf, dedupeWorkItems, needsYou, sortWorkItems, type WorkItem } from "./work-queue";

/** Same actionable queue, limited presentation. No counts or outcomes invented. */
export function focusTasks(items: WorkItem[], now = new Date(), timezone?: string): WorkItem[] {
  const ordered = sortWorkItems(needsYou(dedupeWorkItems(items)));
  // Keep the existing kind priority inside each window. A later reply
  // should never bury a proposal with an earlier due date today.
  const rank = { overdue: 0, due_today: 1, remaining: 2 };
  return ordered.map(item => ({
    item, band: rank[bucketOf(item, now, timezone)],
    time: item.due ? Date.parse(item.due) : NaN,
  })).sort((a,b) => a.band - b.band || (a.band < 2 ? a.time - b.time : 0))
    .slice(0, 4).map(row => row.item);
}
