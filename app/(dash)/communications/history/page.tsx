import Link from "next/link";
import { NextResponse } from "next/server";
import { requireOrgContext } from "@/lib/org-guard";
import { rejectOrgPageResponse } from "@/lib/org-page-guard";
import { communicationsLedger, LEDGER_FILTERS, type LedgerOptions } from "@/lib/communications-ledger";
import { EmailMessage } from "@/components/email-message";
import { MESSAGE_STATE_LABEL, MESSAGE_STATE_MEANING } from "@/lib/domain/message-state";
import { communicationTimestamp } from "@/lib/domain/communication-timestamp";

export const dynamic = "force-dynamic";

export default async function CommunicationsHistory({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireOrgContext();
  if (ctx instanceof NextResponse) rejectOrgPageResponse(ctx);
  const raw = await searchParams;
  const opts: LedgerOptions = {};
  for (const key of ["q", "status", "sub", "project", "thread", "before"] as const) {
    const value = raw[key]; opts[key] = Array.isArray(value) ? value[0] : value;
  }
  const { rows, next } = await communicationsLedger(ctx.orgId, opts);
  function href(changes: LedgerOptions) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries({ ...opts, ...changes })) if (value) params.set(key, value);
    return params.size ? `/communications/history?${params}` : "/communications/history";
  }
  return <div className="page-shell scroll-thin overflow-y-auto p-5">
    <div className="mx-auto w-full max-w-4xl space-y-5">
      <header className="space-y-2">
        <Link href="/communications" className="inline-flex min-h-11 items-center text-sm text-accent">Back to inbox</Link>
        <h1 className="text-2xl font-semibold">Communication history</h1>
        <p className="text-sm text-muted-foreground">Search by subcontractor, project or message. Sent records include historical sends. Check Failed or refused for bounces. Provider accepted requires a handoff time and a message ID. Legacy delivery labels can come from tracking activity. Inbox placement and readership are unconfirmed.</p>
        <Link className="inline-flex min-h-11 items-center text-sm font-medium text-accent" href={opts.project ? `/outreach?project=${encodeURIComponent(opts.project)}` : "/outreach"}>Review outreach by solicitation</Link>
        {opts.sub && <Link href={`/subs/${encodeURIComponent(opts.sub)}`} className="mr-4 text-sm text-accent">Contact record</Link>}
        {opts.project && <Link href={`/opportunity/${encodeURIComponent(opts.project)}`} className="text-sm text-accent">Project record</Link>}
      </header>
      <form data-clarity-mask="true" className="mail-filters flex flex-wrap items-end gap-3" action="/communications/history">
        {["sub", "project", "thread"].map(key => opts[key as keyof LedgerOptions] && <input key={key} type="hidden" name={key} value={opts[key as keyof LedgerOptions]} />)}
        <label className="min-w-0 w-full flex-none text-sm sm:w-auto sm:flex-1">Search messages
          <input className="input mt-1 w-full" name="q" type="search" defaultValue={opts.q} placeholder="Company, email or project" maxLength={300} />
        </label>
        <label className="min-w-0 max-w-full text-sm">Outcome
          <select className="input mt-1 block w-full min-h-12" name="status" defaultValue={opts.status ?? "all"}>
            {Object.entries(LEDGER_FILTERS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <button className="btn-primary" type="submit">Search</button>
        {(opts.q || (opts.status && opts.status !== "all") || opts.before) && <a href={href({ q: undefined, status: undefined, before: undefined })} className="btn-ghost">Clear search filters</a>}
        {(opts.sub || opts.project || opts.thread) && <Link href="/communications/history" className="btn-ghost">View all account history</Link>}
      </form>
      {rows.length === 0 && <p className="card" role="status">No stored records match these filters.</p>}
      <div className="space-y-6">{rows.map(row => {
        const recorded = communicationTimestamp(row.created_at);
        return <section key={row.id} className="space-y-2">
        <div className="flex flex-wrap gap-x-4 text-sm [&_a]:inline-flex [&_a]:min-h-11 [&_a]:items-center [&_a]:break-words [overflow-wrap:anywhere]">
          {row.subcontractor_id && <Link className="text-accent" href={`/subs/${row.subcontractor_id}`}>{row.company_name ?? "Contact record"}</Link>}
          {row.opportunity_id && <Link className="text-accent" href={`/opportunity/${row.opportunity_id}`}>{row.opportunity_title ?? "Project record"}</Link>}
          {row.channel === "email" && <Link className="text-accent" href={href({ thread: row.thread_key, before: undefined, q: undefined, status: undefined })}>All messages in thread</Link>}
          {row.channel === "email" && <Link className="text-accent" href={`/communications?c=${encodeURIComponent(row.thread_key)}`}>Open conversation</Link>}
        </div>
        {row.channel === "email" ? <EmailMessage body={row.body} subject={row.subject}
          direction={row.direction === "inbound" ? "inbound" : "outbound"}
          sender={row.sender_email} recipient={row.recipient_email} contact={row.company_name ?? "Contact"} date={row.created_at}>
          <details className="w-full text-sm">
            <summary className="min-h-11 cursor-pointer py-3 font-medium">{MESSAGE_STATE_LABEL[row.state]}</summary>
            {row.direction === "outbound" && <dl className="mb-3 space-y-2">
              {([
                ["Provider attempt", row.provider_attempted_at],
                [row.provider && row.gmail_message_id ? "Provider acceptance" : "Handoff time, incomplete evidence", row.provider_accepted_at],
                ["Open signal", row.opened_at], ["Link signal", row.clicked_at], ["Reply recorded", row.replied_at],
                ["Saved follow-up time", row.follow_up_at],
              ] as const).map(([label, at]) => at && <div key={label} className="flex flex-wrap justify-between gap-x-3">
                <dt>{label}</dt><dd>{communicationTimestamp(at).label}</dd>
              </div>)}
              <div><dt className="font-medium">Delivery evidence</dt>
                <dd>{row.state === "bounced" || row.state === "blocked" ? "Recipient rejection recorded." : "No independent recipient server receipt verified."} Tracking requests can be automated. A saved follow-up time does not confirm a send.</dd>
              </div>
            </dl> }
            <p className="pb-3">{MESSAGE_STATE_MEANING[row.state]}</p>
          </details>
          {row.gmail_message_id && <span className="text-xs text-muted-foreground">Mail service message ID recorded; this alone does not confirm delivery</span>}
        </EmailMessage> : <article className="card space-y-2">
          <p className="text-sm font-medium">{row.channel} · {row.subject ?? "Saved record"}</p>
          <time className="text-xs text-muted-foreground" dateTime={recorded.dateTime}>Recorded: {recorded.label}</time>
          <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{row.body ?? "No content recorded."}</p>
        </article>}
      </section>;
      })}</div>
      <nav className="flex justify-between pb-6" aria-label="Ledger pages">
        {opts.before ? <Link className="btn-ghost" href={href({ before: undefined })}>Newest records</Link> : <span />}
        {next && <Link className="btn-ghost" href={href({ before: next })}>Older records</Link>}
      </nav>
    </div>
  </div>;
}
