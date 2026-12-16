/**
 * What actually happened to one email, and whether an inbound message counts
 * as somebody answering.
 *
 * The log showed `sent` for everything it had not heard otherwise about, so a
 * message that was refused by the receiving server and one that arrived and
 * was read looked identical until you opened the row. The states below are the
 * ones the transport can actually tell us apart, and no others: inventing
 * `queued` for a system that writes the row after the send would be a status
 * that is never true.
 *
 * Pure.
 */

export type MessageState =
  | "queued"
  | "attempting"
  | "unknown"
  | "received"
  | "replied"
  | "clicked"
  | "opened"
  | "delivered"
  | "sent"
  | "delayed"
  | "bounced"
  | "blocked"
  | "failed"
  /*
   * Written on purpose and not handed to any provider: a Sources Sought
   * response waiting for a person to send it, or an approach held back for a
   * firm with no verified address. Not `failed` -- nothing broke -- and
   * emphatically not `sent`, which is what the column's default called 140
   * such drafts and 250-odd held approaches in production until 2026-09-08.
   */
  | "draft"
  /*
   * Not sent, by rule: a do-not-contact address, a stopped pursuit, or a
   * paused mailbox. Nothing broke and nobody is waiting to send it. Kept
   * apart from `failed` because a held approach is not ours to fix.
   */
  | "held";

export const MESSAGE_STATE_LABEL: Record<MessageState, string> = {
  queued: "Queued, not attempted",
  attempting: "Attempt recorded, outcome unconfirmed",
  unknown: "Delivery uncertain",
  received: "From them",
  replied: "They replied",
  clicked: "Link activity recorded",
  opened: "Open activity recorded",
  delivered: "Historical delivery label",
  sent: "Sent, no confirmation yet",
  delayed: "Delayed, still trying",
  bounced: "Delivery rejected",
  blocked: "Blocked by their server",
  failed: "Never sent",
  draft: "Draft, not sent",
  held: "Held, not sent",
};

/** What each state means for the person reading it, and what it asks of them. */
export const MESSAGE_STATE_MEANING: Record<MessageState, string> = {
  queued: "The request is recorded. No provider attempt is recorded yet.",
  attempting: "A provider attempt was recorded. Do not resend without checking Gmail Sent.",
  unknown: "The provider outcome could not be confirmed. Check Gmail Sent; this request will not be replayed.",
  received: "They wrote to you.",
  replied: "A reply was recorded. Review the message before counting it as a quote.",
  clicked: "A link request was recorded. Automated security checks can cause this; it does not prove a person read the email.",
  opened: "An open event was recorded. Image proxies and automated checks can cause this; it does not prove a person read the email.",
  delivered: "Older tracking events could set this label. No separate recipient server receipt is available.",
  sent: "A send was recorded. Check the provider record for the handoff. Recipient server acceptance is unknown.",
  delayed: "Their server is not accepting it yet. Delivery is still being retried.",
  bounced: "A permanent delivery rejection was recorded. Review the saved reason; it does not always mean the address is invalid.",
  blocked: "Their server refused it on policy grounds. The address may be fine.",
  failed: "The send itself failed, so it never left here. This one is ours to fix.",
  draft: "Written but never sent. It is waiting for a person to review it and send it.",
  held: "Not sent, by rule: the address is on the do-not-contact list, the pursuit was stopped, or the mailbox is paused.",
};

/** Whether a state means the message did not arrive. */
export function isFailure(state: MessageState): boolean {
  return state === "bounced" || state === "blocked" || state === "failed";
}

/** Whether a state means nothing has left here yet, failure or not. */
export function isUnsent(state: MessageState): boolean {
  return state === "failed" || state === "draft" || state === "held";
}

export interface MessageRow {
  /** Undefined only for callers that have not loaded provider evidence. */
  provider?: string | null;
  direction: string;
  delivery_state: string | null;
  delivery_detail: string | null;
  opened_at: string | Date | null;
  clicked_at: string | Date | null;
  replied_at: string | Date | null;
  subject: string | null;
  body?: string | null;
  meta?: { kind?: string; auto?: boolean } | null;
}

/*
 * Phrases a receiving server uses when it is refusing on policy rather than
 * because the address is wrong. The distinction is worth drawing because the
 * fixes are opposite: a bounce means correct the address, a block means the
 * address is probably right and the sending domain needs attention.
 */
const BLOCK_PHRASES = [
  "blocked",
  "policy",
  "spam",
  "reject",
  "denied",
  "blacklist",
  "blocklist",
  "reputation",
  "not authorized",
  "unsolicited",
];

function looksBlocked(detail: string | null): boolean {
  if (!detail) return false;
  const d = detail.toLowerCase();
  return BLOCK_PHRASES.some((p) => d.includes(p));
}

/**
 * The one state a message is in.
 *
 * Failure beats engagement, always. A bounced message cannot have been opened,
 * so if both are somehow recorded the failure is what gets shown: the opposite
 * order would put "Opened" on a message that never arrived, which is the exact
 * kind of confident wrong answer that makes a person stop trusting the page.
 */
export function messageState(m: MessageRow): MessageState {
  if (m.direction === "inbound") return "received";

  const ds = m.delivery_state ?? "unknown";
  if (ds === "queued" || ds === "attempting" || ds === "unknown") return ds;
  if (ds === "failed") return "failed";
  if (ds === "draft") return "draft";
  if (ds === "held") return "held";
  if (ds === "bounced") return looksBlocked(m.delivery_detail) ? "blocked" : "bounced";
  if (ds === "deferred") return "delayed";
  if (m.provider === null || m.provider === "" || !["sent", "delivered"].includes(ds)) return "unknown";

  if (m.replied_at) return "replied";
  if (m.clicked_at) return "clicked";
  if (m.opened_at) return "opened";
  if (ds === "delivered") return "delivered";
  return "sent";
}

/*
 * Subjects that mean a machine wrote back. Matched on the subject because that
 * is what every one of these puts it in, and because the alternative -- header
 * inspection -- needs data the poll does not keep.
 */
/*
 * Written once, as strings, because both sides need them. The thread list
 * decides "does this need a reply" in SQL over every conversation in the
 * account, and the thread pane decides it in TypeScript over the messages it
 * has loaded. Two copies of this list would drift, and the way you would find
 * out is a subcontractor being chased because an out-of-office counted on one
 * screen and not the other.
 *
 * Postgres advanced regular expressions accept this syntax as written, so the
 * SQL form is the same strings joined with alternation, matched case
 * insensitively with `~*`.
 */
export const AUTOMATIC_SUBJECT_SOURCES = [
  "^\\s*auto[\\s-]?repl(y|ies)",
  "^\\s*automatic reply",
  "^\\s*out of (the )?office",
  "^\\s*undeliverable",
  "^\\s*delivery status notification",
  "^\\s*mail delivery (failed|subsystem)",
  "^\\s*returned mail",
  "^\\s*failure notice",
  "vacation (auto)?repl(y|ies)",
];

/** The same list as one pattern, for `subject ~* $1` in Postgres. */
export const AUTOMATIC_SUBJECT_SQL = AUTOMATIC_SUBJECT_SOURCES.map((s) => `(${s})`).join("|");

const AUTOMATIC_SUBJECT_PATTERNS = AUTOMATIC_SUBJECT_SOURCES.map((s) => new RegExp(s, "i"));

// A saved plain-subject absence notice is not a substantive bid response.
// Inspect only the opening, never an old quoted notice beneath a real reply.
// A price, attachment or substantive answer keeps it in the review path.
export const ABSENCE_BODY_PREFIX = String.raw`^\s*(i am|i'm|i’m)\s+(currently\s+)?(out of (the )?office|away from (the )?office)`;
export const SUBSTANTIVE_REPLY_BODY = String.raw`(quote|pricing|price|estimate|attach|interested|declin|proposal|can perform|cannot perform|can't perform|unable to perform|not available for|available for (this|the) (job|project))`;

/** Same evidence rule for the thread list, navigation count and detail pane. */
export function automaticMessageSql(alias: string, subjectPatternParameter: string): string {
  if (!/^[a-z][a-z0-9_]*$/i.test(alias) || !/^\$[1-9][0-9]*$/.test(subjectPatternParameter))
    throw new Error("Automatic-message SQL requires trusted aliases and parameters.");
  const literal = (s: string) => `'${s.replace(/'/g, "''")}'`;
  return `(coalesce(${alias}.meta->>'auto','false')='true'
    or coalesce(${alias}.subject,'') ~* ${subjectPatternParameter}
    or (left(coalesce(${alias}.body,''),700) ~* ${literal(ABSENCE_BODY_PREFIX)}
      and left(coalesce(${alias}.body,''),700) !~* ${literal(SUBSTANTIVE_REPLY_BODY)}))`;
}

/** True when an inbound message was written by a machine, not a person. */
export function isAutomatic(m: Pick<MessageRow, "subject" | "body" | "meta">): boolean {
  if (m.meta?.auto === true) return true;
  const subject = m.subject ?? "";
  if (AUTOMATIC_SUBJECT_PATTERNS.some((re) => re.test(subject))) return true;
  const opening = (m.body ?? "").slice(0, 700);
  return new RegExp(ABSENCE_BODY_PREFIX, "i").test(opening)
    && !new RegExp(SUBSTANTIVE_REPLY_BODY, "i").test(opening);
}

/**
 * Whether this message counts as somebody answering.
 *
 * Bounces, blocks and out-of-office notices arrive as inbound mail and were
 * being counted as replies, which inflated the response rate and, worse, took
 * a subcontractor off the chase list because the system believed they had
 * answered. An automatic acknowledgement is the absence of an answer, not a
 * quiet one.
 */
export function isGenuineReply(m: MessageRow): boolean {
  return m.direction === "inbound" && !isAutomatic(m);
}
