import { PendingLink as Link } from "@/components/pending-link";
import { DeadlineBadge } from "@/components/deadline-badge";
import type { WorkItem } from "@/lib/domain/work-queue";
import type { AutomationHealth } from "@/lib/domain/automation-health";
import { storedTimestamp } from "@/lib/domain/stored-timestamp";
import { focusTasks } from "@/lib/domain/focused-workspace";

export function FocusedToday({ items, overdue, dueToday, completed, activity, incomplete = false, setupRemaining = 0,
  waiting = 0, blocked = 0, urgent = 0, review = 0, health, paused, now, timezone }: {
  waiting?: number; blocked?: number; urgent?: number; review?: number;
  health?: AutomationHealth | null; paused?: boolean; now?: Date; timezone?: string;
  items: WorkItem[]; overdue: number; dueToday: number; completed: number;
  activity: string[]; incomplete?: boolean; setupRemaining?: number;
}) {
  const [next, ...upcoming] = focusTasks(items, now, timezone);
  const interrupted = paused || (health && health.state !== "healthy");
  const followUp = interrupted ? ["/agents", "Check automation"] :
    urgent ? ["/today#urgent", "View deadlines"] :
    review ? ["/today#reply-reviews", "Review replies"] : null;
  // Native fragment navigation reliably emits hashchange for TodayDetails.
  const ActionLink = !next && !incomplete && (setupRemaining > 0 || followUp) ? "a" : Link;
  return <section aria-label="Your day at a glance" className="focused-today space-y-7">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Link href="/agents" className="inline-flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 text-sm hover:underline">
        <span className={interrupted ? "font-semibold text-risk" : "font-semibold text-foreground"}>
          {paused ? "Automation is paused" : health?.state === "healthy" ? "Automation · " + health.headline : health?.headline ?? "Check automation status"}
        </span>
        {health && <span className="text-muted-foreground">
          {health.errors24h > 0 ? `${health.errors24h} error${health.errors24h === 1 ? "" : "s"} recorded in 24h` : health.lastSuccessAt ? "Last success " + storedTimestamp(health.lastSuccessAt).label : "No recent success recorded"}
        </span>}
      </Link>
      <Link href="/workbench" className="inline-flex min-h-11 items-center text-sm font-medium text-accent">All tasks <span aria-hidden className="ml-2">↗</span></Link>
    </div>
    {(urgent > 0 || review > 0 || blocked > 0) && <nav aria-label="Items to review" className="flex flex-wrap gap-x-5 gap-y-1 border-y border-border">
      {urgent > 0 && <a href="#urgent" className="inline-flex min-h-11 items-center text-sm font-semibold text-risk hover:underline">Upcoming bid deadlines ({urgent})</a>}
      {review > 0 && <a href="#reply-reviews" className="inline-flex min-h-11 items-center text-sm font-semibold text-accent hover:underline">Replies to review ({review})</a>}
      {blocked > 0 && <a href="/today?due=blocked#queue" className="inline-flex min-h-11 items-center text-sm font-semibold text-risk hover:underline">Blocked tasks ({blocked})</a>}
    </nav>}
    <div className="day-priority">
    <article className="rounded-2xl border border-accent/20 bg-surface p-5 sm:p-7" data-next-task>
      <p className="text-xs font-semibold text-accent">{next ? "Your next task" : incomplete ? "Check your workspace" : setupRemaining ? "Get started" : followUp ? "Review needed" : "You're caught up"}</p>
      <h2 className="mt-3 max-w-3xl font-display text-xl leading-snug text-foreground sm:text-2xl">{next?.title ?? (incomplete ? "Refresh your task information" : setupRemaining ? "Finish setting up BrostCo" : followUp ? "Check the latest status before moving on" : "No tasks need you right now")}</h2>
      {next?.context && <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{next.context}</p>}
      {next && <div className="mt-3"><DeadlineBadge deadline={next.due ?? null} /></div>}
      {next?.blocker || next?.reason ? <p className="mt-3 max-w-2xl text-sm leading-relaxed text-muted-foreground">{next.blocker || next.reason}</p> : null}
      <ActionLink href={next?.href ?? (incomplete ? "/today" : setupRemaining ? "/today#setup-checklist" : followUp?.[0] ?? "/pipeline")} className="btn-primary mt-5">{next ? next.actionLabel || "Open task" : incomplete ? "Refresh Today" : setupRemaining ? "Continue setup" : followUp?.[1] ?? "View opportunities"}</ActionLink>
    </article>
      <section aria-labelledby="workload-title"><h2 id="workload-title" className="mb-3 text-base font-semibold">At a glance</h2>
        <div className="rounded-2xl border border-border/60 bg-surface p-5">
          <dl className="space-y-4">
            {[{label:"Overdue",value:overdue,href:"/today?due=overdue#queue"},{label:"Due today",value:dueToday,href:"/today?due=due_today#queue"},{label:"Waiting on others",value:waiting,href:"/today?due=waiting_on_others#queue"},{label:"Completed today",value:completed,href:"/today?due=completed_today#queue"}].map(row => <div key={row.label} className="flex items-center justify-between gap-4"><dt className="text-sm text-muted-foreground"><a href={row.href} className="inline-flex min-h-11 items-center hover:underline">{row.label}</a></dt><dd className="num text-xl font-semibold">{incomplete ? "Not available" : row.value}</dd></div>)}
          </dl>
          <p className="mt-4 text-xs leading-relaxed text-muted-foreground">Overdue and due today refer to task due dates. Review timers and agency bid deadlines are separate; check each opportunity before acting.</p>
        </div>
      </section>
    </div>
    <div className="day-queue">
      <section aria-labelledby="up-next-title">
        <div className="mb-3 flex items-center justify-between"><h2 id="up-next-title" className="text-base font-semibold">Up next</h2><span className="text-xs text-muted-foreground">{upcoming.length} shown</span></div>
        <div className="divide-y divide-border/60 rounded-2xl border border-border/60 bg-surface px-5">
          {upcoming.length ? upcoming.map(item => <Link key={item.key} href={item.href} data-upcoming-task className="flex min-h-20 flex-wrap items-center justify-between gap-3 py-4">
            <span className="min-w-0"><span className="block text-sm font-medium leading-relaxed">{item.title}</span>{item.context && <span className="mt-1 block [overflow-wrap:anywhere] text-sm text-muted-foreground">{item.context}</span>}</span>{item.due && <span className="mt-1 block text-xs text-muted-foreground">Due {storedTimestamp(item.due).label}</span>}<span aria-hidden className="shrink-0 text-accent">↗</span>
          </Link>) : <p className="py-6 text-sm text-muted-foreground">{incomplete ? "Task information is incomplete." : "Nothing else needs you right now."}</p>}
        </div>
      </section>

    </div>
    <section aria-labelledby="recent-work-title">
      <div className="flex items-center justify-between gap-3"><h2 id="recent-work-title" className="text-base font-semibold">Last 24 hours</h2><Link href="/activity" className="inline-flex min-h-11 items-center text-sm text-accent">View activity</Link></div>
      <div className="flex flex-wrap gap-x-5 text-sm font-medium text-accent">
        <Link className="inline-flex min-h-11 items-center hover:underline" href="/outreach">Track sent requests</Link>
        <Link className="inline-flex min-h-11 items-center hover:underline" href="/communications">Review conversations</Link>
      </div>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{incomplete ? "Check activity for the latest recorded work." : activity.length ? activity.join(" · ") : "No new activity is recorded in this summary."}</p>
    </section>
  </section>;
}
