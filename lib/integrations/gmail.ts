/**
 * Gmail client. Every tenant connects their own inbox and all of their outreach
 * sends from it, with reply detection and open/click tracking.
 *
 * Tokens are keyed by (provider, org_id) in integration_tokens, so one
 * customer's connection can never be used to send as another. The OAuth client
 * id/secret are platform-level (one Google app, many connected inboxes), which
 * is what makes Connect Google Inbox a single button for the customer.
 *
 * GMAIL_REFRESH_TOKEN remains supported as a headless escape hatch for the
 * founding tenant only. Degrades gracefully when not configured.
 */
import { google } from "googleapis";
import { reserveGmailQuota } from "./gmail-quota";
import { decodeGmailRemainder, encodeGmailRemainder } from "./gmail-cursor";
import { config } from "../config";
import { queryOne, query } from "../db";
import { tryResolveTenantOrgId } from "../tenant";
import { LEGACY_ORG_ID } from "../tenant-context";
import { encryptSecret, decryptSecret } from "../integration-settings";
import { gmailFailureOutcome } from "./gmail-send-failure";
import { describeSendFailure } from "./gmail-send-failure";
import { decodeInboundText, inboundText } from "../domain/inbound-text";
import { attachmentFilename, encodedHeader, mimeBase64, senderHeader, singleMailbox } from "../domain/email-mime";
import { emailText } from "../domain/email-body";

export { describeSendFailure } from "./gmail-send-failure";

/**
 * Gmail OAuth grants are the platform's single most sensitive stored secret:
 * a refresh token is a standing, long-lived key to read and send from a
 * customer's entire mailbox. Storing it as plaintext JSON meant anyone with a
 * read of the integration_tokens table held live inbox access for every
 * tenant. These two helpers wrap the token object so the refresh_token is
 * AES-256-GCM encrypted at rest (same scheme as UI-managed API keys), while
 * staying compatible with rows written before this change.
 */
function encryptTokenData(tokens: Record<string, unknown>): Record<string, unknown> {
  const rt = tokens.refresh_token;
  if (typeof rt === "string" && rt && !rt.startsWith("v1:")) {
    return { ...tokens, refresh_token: encryptSecret(rt) };
  }
  return tokens;
}

/** Read a stored refresh_token, decrypting v1 rows and passing legacy plaintext through. */
function readRefreshToken(data: { refresh_token?: string } | null | undefined): string | null {
  const rt = data?.refresh_token;
  if (!rt) return null;
  // A row written before encryption shipped is plaintext; a decrypt attempt on
  // it returns null, so fall back to the raw value. New rows start "v1:".
  if (rt.startsWith("v1:")) return decryptSecret(rt);
  return rt;
}

export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.modify",
];

function oauthClient() {
  return new google.auth.OAuth2({
    clientId: config.gmail.clientId,
    clientSecret: config.gmail.clientSecret,
    redirectUri: config.gmail.redirectUri,
    transporterOptions: { timeout: 15_000, retry: false },
  });
}

/**
 * Consent URL for the operator to authorize Gmail (offline access for refresh
 * token). Accepts an opaque `state` so the callback can verify this browser
 * initiated the flow (CSRF protection, a logged-in operator who followed an
 * attacker-crafted callback URL would otherwise connect the attacker's Gmail).
 */
export function getAuthUrl(state?: string): string {
  return oauthClient().generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: GMAIL_SCOPES,
    state,
  });
}

/**
 * Exchange an OAuth code for tokens and persist them against ONE organization.
 *
 * Google only returns a refresh token on the first consent for an account, so
 * a reconnect that omits it must not blank out the stored one. The insert
 * therefore merges into the existing token blob rather than replacing it.
 */
export async function exchangeCode(
  code: string,
  orgId: string
): Promise<{ email?: string; senderReset?: boolean }> {
  const client = oauthClient();
  const { tokens } = await client.getToken(code);

  /*
   * Which mailbox this grant belongs to, or no grant at all.
   *
   * The address is the identity: it is the From on every email the tenant
   * sends and the mailbox their replies are read from. A token stored without
   * it is worse than no token, because the connection then looks healthy while
   * the app sends under whatever address was there before, which may belong to
   * an account this grant cannot send as. Tried twice for a transient failure,
   * then refused, which leaves the previous connection exactly as it was and
   * asks the operator to try again.
   */
  let email: string | undefined;
  client.setCredentials(tokens);
  const api = google.gmail({ version: "v1", auth: client });
  for (let attempt = 0; attempt < 2 && !email; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 400));
    try {
      const prof = await api.users.getProfile({ userId: "me" });
      email = prof.data.emailAddress ?? undefined;
    } catch {
      // Retried once above; reported below if it never succeeds.
    }
  }
  if (!email) {
    throw new Error(
      "Google did not say which account was authorized, so the connection was not saved. Nothing changed. Try connecting again."
    );
  }

  /*
   * Whether the chosen sending address may survive this reconnect.
   *
   * It may, and should, when the same mailbox is being reconnected: that is
   * ordinary maintenance (a grant lapsed, the owner signed in again), and
   * clearing it would silently revert every outreach email to the authorized
   * address with nobody told.
   *
   * It may not when a different mailbox is connected. An alias belongs to the
   * account that verified it, so carried across, Gmail refuses every send and
   * outreach stops dead.
   */
  const prior = await queryOne<{ email: string | null; send_as: string | null; connection_generation: string }>(
    `select email, send_as, connection_generation from integration_tokens where provider = 'gmail' and org_id = $1`,
    [orgId]
  );
  const keepSendAs = Boolean(
    prior?.email && email.toLowerCase() === prior.email.toLowerCase()
  );
  const senderReset = Boolean(prior?.send_as) && !keepSendAs;
  if (!keepSendAs && !tokens.refresh_token) {
    throw new Error("Google did not provide an offline grant for the replacement mailbox. The previous connection was preserved. Reconnect with offline consent.");
  }

  const saved = await query<{ provider: string }>(
    `insert into integration_tokens (provider, org_id, data, email, status, last_error, updated_at)
     values ('gmail', $1, $2::jsonb, $3, 'connected', null, now())
     on conflict (provider, org_id) do update set
       -- Merge so a reconnect without a fresh refresh_token keeps the old one.
       data       = case when $4 then integration_tokens.data || excluded.data
                         else excluded.data end,
       connection_generation = gen_random_uuid(),
       -- Not coalesced: the grant being stored is this mailbox's, so the
       -- stored identity has to be this mailbox and never the previous one.
       email      = excluded.email,
       send_as    = case when $4 then integration_tokens.send_as else null end,
       status     = 'connected',
       last_error = null,
       updated_at = now()
     where integration_tokens.connection_generation=$5::uuid
     returning provider`,
    [
      orgId,
      JSON.stringify(encryptTokenData(tokens as Record<string, unknown>)),
      email,
      keepSendAs,
      prior?.connection_generation ?? null,
    ]
  );
  if (!saved.length) {
    throw new Error("The Gmail connection changed during authorization. The newer connection was preserved; reload Integrations before reconnecting.");
  }

  // A new grant can see a different set of verified addresses.
  sendAsCache.delete(orgId);
  authProbeCache.delete(orgId);

  return { email, senderReset };
}

/** Which organization's inbox to act as, defaulting to the caller's tenant. */
async function resolveOrg(orgId?: string): Promise<string | null> {
  return orgId ?? (await tryResolveTenantOrgId());
}

async function getRefreshGrant(orgId: string, storedOnly = false): Promise<{refresh: string; generation: string | null; mailboxEmail: string | null} | null> {
  const row = await queryOne<{ data: { refresh_token?: string }; connection_generation?: string; email?: string | null }>(
    `select data, connection_generation, email from integration_tokens where provider = 'gmail' and org_id = $1`,
    [orgId]
  );
  const stored = readRefreshToken(row?.data);
  if (stored) return {refresh:stored,generation:row?.connection_generation ?? null,mailboxEmail:row?.email ?? null};
  // Headless escape hatch, founding tenant only. Handing this env token to any
  // other org would let them send from the platform's own mailbox.
  if (!storedOnly && orgId === LEGACY_ORG_ID && config.gmail.refreshToken) {
    return {refresh:config.gmail.refreshToken,generation:null,mailboxEmail:null};
  }
  return null;
}

/**
 * Record why an inbox stopped working. A user can revoke access from their
 * Google account at any time and we only learn about it when a call fails, so
 * the failure is stored rather than swallowed, and the UI can tell them to
 * reconnect instead of silently sending nothing.
 */
async function markConnectionError(orgId: string, message: string, generation: string | null): Promise<void> {
  if (!generation) return; // An environment grant cannot change a stored connection.
  const revoked = /invalid_grant|unauthorized|invalid_client|Token has been expired or revoked/i.test(
    message
  );
  await query(
    `update integration_tokens
        set status = $2, last_error = $3, updated_at = now()
      where provider = 'gmail' and org_id = $1 and connection_generation=$4::uuid`,
    [orgId, revoked ? "revoked" : "error", message.slice(0, 500), generation]
  ).catch((error) => {
    console.error(
      `[gmail] could not persist the connection failure for org ${orgId}: ${(error as Error).message}`
    );
  });
}

/**
 * Cached answer to "can this org's grant still produce an access token".
 *
 * Kept small and short-lived: this is asked on a public endpoint, so it must
 * not turn into a Google call per request.
 */
const authProbeCache = new Map<string, { ok: boolean; at: number }>();
const AUTH_PROBE_TTL_MS = 60 * 1000;

/** Test seam: forget cached auth probes. */
export function __resetAuthProbeCache(): void {
  authProbeCache.clear();
}

/**
 * One address this mailbox is allowed to send as.
 *
 * Either the account Google authorized, or a "Send mail as" address the owner
 * has already verified with Google. Both are things Gmail will accept in a
 * From header; nothing else is, which is why the settings UI offers a list
 * from Google rather than a text box.
 */
export interface GmailSendAsOption {
  address: string;
  displayName: string | null;
  /** The account's own address, as opposed to an alias added to it. */
  isPrimary: boolean;
}

export type GmailSendAsList =
  | { ok: true; options: GmailSendAsOption[] }
  | { ok: false; error: string };

/**
 * Google's answer changes only when somebody edits their Gmail settings, and
 * it is read on every render of the integrations page to check that the
 * chosen address is still verified. Cached briefly so that page costs one
 * call rather than one per visit.
 */
const sendAsCache = new Map<string, { at: number; list: GmailSendAsList }>();
const SEND_AS_TTL_MS = 5 * 60 * 1000;

/** Test seam, and the way a save re-reads Google instead of a stale list. */
export function __resetSendAsCache(orgId?: string): void {
  if (orgId) sendAsCache.delete(orgId);
  else sendAsCache.clear();
}

const clientGenerations = new WeakMap<object,string | null>();
export interface MailboxSendEvidence { mailboxEmail: string | null; connectionGeneration: string | null }
const clientIdentities = new WeakMap<object,MailboxSendEvidence>();

/** Authorized Gmail client for one organization, or null if not connected. */
async function gmailClient(orgId?: string, storedOnly = false) {
  if (!config.gmail.configured) return null;
  const org = await resolveOrg(orgId);
  if (!org) return null;
  const grant = await getRefreshGrant(org,storedOnly);
  if (!grant) return null;
  const client = oauthClient();
  client.setCredentials({ refresh_token: grant.refresh });
  const api = google.gmail({ version: "v1", auth: client });
  clientGenerations.set(api,grant.generation);
  clientIdentities.set(api,{mailboxEmail:grant.mailboxEmail,connectionGeneration:grant.generation});
  return api;
}

type GmailSendResult = {
  outcome?: "not_attempted" | "refused" | "unknown" | "accepted";
  disabled?: boolean;
  /** True when a later in-window attempt may send. Never a permanent failure. */
  retryable?: boolean;
  /** Set when the resolved weekday business-hours gate held the message. */
  heldForSendWindow?: boolean;
  messageId?: string;
  threadId?: string;
  /** The real RFC822 Message-ID header, for In-Reply-To on later sends. */
  rfc822MessageId?: string;
  error?: string;
};

export interface SendEmailParams {
  /**
   * Platform system mail only: password resets, digests, and operator alerts.
   * Outreach, RFQ, sources-sought, and backlink must leave this unset. The
   * weekday business-hours gate then refuses the provider call.
   */
  transactional?: boolean;
  /**
   * Subcontractor this message is for, when there is one. The send window
   * reads that row's stored state and city. Backlink and system mail omit it.
   */
  subcontractorId?: string;
  dispatchIntentId?: string;
  beforeProviderSend?: (from: string, identity?: MailboxSendEvidence) => Promise<void>;
  to: string;
  subject: string;
  html: string;
  text?: string;
  /** Our tracking id; used to inject the open pixel + wrap links. */
  trackingId?: string;
  /**
   * Explicit From address (display name + bare address, e.g.
   * "BROSTCO <info@brostco.com>"). Overrides the ambient GMAIL_SENDER env
   * var. Use this when the outreach transport needs a canonical sender
   * regardless of which Gmail account is authenticated.
   */
  from?: string;
  replyTo?: string;
  /** HTTPS endpoint for an actual marketing opt-out, never a tracking URL. */
  unsubscribeUrl?: string;
  /** Which tenant's connected inbox to send from. Defaults to the caller's. */
  orgId?: string;
  /**
   * Existing Gmail thread to reply inside. Both this and inReplyTo are needed:
   * threadId tells the API which conversation, while In-Reply-To/References are
   * what the RECIPIENT's mail client uses to thread it on their side.
   */
  threadId?: string;
  /** Message-Id of the message being replied to. */
  inReplyTo?: string;
  /**
   * The conversation's full Message-ID chain, oldest first.
   *
   * References carried only the immediate parent. That is enough for a
   * two-message exchange and stops being enough after it: a client that
   * cannot see the whole chain -- Outlook conspicuously -- has no way to
   * connect the third message to the first, so a second follow-up opened a
   * new conversation even though In-Reply-To was set correctly.
   */
  references?: string[];
  attachments?: { filename: string; content: Buffer; mime?: string }[];
}

/**
 * The References header value: the whole chain, oldest first, with the parent
 * last and never duplicated.
 *
 * RFC 5322 asks for the parent's References plus the parent's own Message-ID,
 * which is exactly what lets a client rebuild a conversation it has only seen
 * part of. Sending just the parent worked until the third message and then
 * quietly stopped working.
 */
export function referencesHeader(params: {
  references?: string[];
  inReplyTo?: string;
}): string {
  const chain = [...(params.references ?? []), ...(params.inReplyTo ? [params.inReplyTo] : [])]
    .flatMap((value) => value.match(/<[^<>\s\r\n]+>/g) ?? []);
  return [...new Set(chain)].join(" ");
}

/** One unfolded header value. Newlines can never create another MIME header. */
function safeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

/** The first syntactically bounded Internet Message-ID in an input value. */
function messageIdHeader(value: string | undefined): string | null {
  return value?.match(/<[^<>\s\r\n]+>/)?.[0] ?? null;
}

/** Build a raw RFC 2822 message (base64url) with tracking baked in. */
export function buildGmailRawMessage(params: SendEmailParams, from: string): string {
  let html = params.html;
  if (params.trackingId) {
    const base = config.appUrl.replace(/\/$/, "");
    const pixel = `<img src="${base}/api/track/open/${params.trackingId}" width="1" height="1" style="display:none" alt="" />`;
    // Wrap http(s) links through the click tracker.
    html = html.replace(
      /href="(https?:\/\/[^"]+)"/g,
      (_m, url) =>
        url === params.unsubscribeUrl ? `href="${url}"` :
          `href="${base}/api/track/click/${params.trackingId}?u=${encodeURIComponent(url)}"`
    );
    html = html.includes("</body>")
      ? html.replace("</body>", `${pixel}</body>`)
      : html + pixel;
  }
  const boundary = "brostco_" + Math.random().toString(36).slice(2);
  const altParts = [
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    mimeBase64(params.text ?? emailText(params.html)),
    "",
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    mimeBase64(html),
    "",
    `--${boundary}--`,
  ];

  const attachments = params.attachments ?? [];
  const inReplyTo = messageIdHeader(params.inReplyTo);
  const references = referencesHeader({
    references: params.references,
    inReplyTo: inReplyTo ?? undefined,
  });
  const safeFrom = senderHeader(from);
  const safeTo = safeHeaderValue(params.to);
  const safeReplyTo = params.replyTo ? safeHeaderValue(params.replyTo) : "";
  const safeSubject = encodedHeader(params.subject);
  const unsubscribeHeaders: string[] = [];
  if (params.unsubscribeUrl) {
    const url = new URL(params.unsubscribeUrl);
    if (url.protocol !== "https:" || url.username || url.password || /[\r\n<>]/.test(params.unsubscribeUrl)) {
      throw new Error("Unsubscribe links must use HTTPS without credentials.");
    }
    unsubscribeHeaders.push(`List-Unsubscribe: <${url.href}>`, "List-Unsubscribe-Post: List-Unsubscribe=One-Click");
  }
  const commonHeaders = [
    `From: ${safeFrom}`,
    `To: ${safeTo}`,
    safeReplyTo ? `Reply-To: ${safeReplyTo}` : "",
    inReplyTo ? `In-Reply-To: ${inReplyTo}` : "",
    references ? `References: ${references}` : "",
    `Subject: ${safeSubject}`,
    params.dispatchIntentId ? `X-Brostco-Intent-ID: ${safeHeaderValue(params.dispatchIntentId)}` : "",
    `Date: ${new Date().toUTCString()}`,
    ...unsubscribeHeaders,
    "MIME-Version: 1.0",
  ].filter(Boolean);
  let headers: string[];
  let body: string[];
  if (attachments.length === 0) {
    headers = [
      ...commonHeaders,
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
    ].filter(Boolean);
    body = altParts;
  } else {
    // multipart/mixed wrapping the alternative part + one part per attachment.
    const mixed = "brostco_mx_" + Math.random().toString(36).slice(2);
    headers = [
      ...commonHeaders,
      `Content-Type: multipart/mixed; boundary="${mixed}"`,
    ].filter(Boolean);
    body = [
      `--${mixed}`,
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      "",
      ...altParts,
      "",
    ];
    for (const a of attachments) {
      const name = Array.from(a.filename.replace(/[\x00-\x1f\x7f]/g, "")).slice(0, 180).join("") || "attachment";
      const safeName = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
      const mime = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(a.mime ?? "") ? a.mime : "application/octet-stream";
      body.push(
        `--${mixed}`,
        `Content-Type: ${mime}; name="${safeName}"`,
        "Content-Transfer-Encoding: base64",
        `Content-Disposition: attachment; filename="${safeName}";\r\n ${attachmentFilename(name)}`,
        "",
        // 76-char lines per RFC 2045.
        mimeBase64(a.content),
        ""
      );
    }
    body.push(`--${mixed}--`);
  }
  const message = headers.join("\r\n") + "\r\n\r\n" + body.join("\r\n");
  return Buffer.from(message)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

type GmailPart = {
  mimeType?: string | null;
  headers?: { name?: string | null; value?: string | null }[] | null;
  filename?: string | null;
  body?: { data?: string | null; attachmentId?: string | null; size?: number | null } | null;
  parts?: GmailPart[] | null;
};

/**
 * Most messages a poll can read in one run.
 *
 * High enough that no ordinary mailbox is ever truncated, low enough that a
 * runaway backlog cannot hold the worker in the fetch loop while every other
 * scheduled job waits behind it. Truncation is reported, never silent.
 */
// Google now charges 20 quota units for messages.get, with a 6,000-unit
// per-user minute limit for newer projects. The old 400-message burst alone
// consumed 8,000 units. One 100-message page leaves room for sends/attachments;
// callers must persist the returned continuation before another scheduled poll.
// https://developers.google.com/workspace/gmail/api/reference/quota (2026-09-09)
export const REPLY_FETCH_CAP = 100;

/**
 * One inbound message, with everything needed to place it in a conversation.
 *
 * The reference chain (rfc822MessageId / inReplyTo / references) is carried
 * because it is the only correlation signal that belongs to the message
 * itself. A Gmail threadId describes how ONE mailbox chose to group things,
 * and a sender address is shared by every conversation we have ever had with
 * a firm; In-Reply-To names the exact email being answered, and survives
 * forwarding, aliasing, and a change of mail provider.
 */
export interface GmailInboundMessage {
  threadId: string;
  from: string;
  to: string;
  cc: string;
  /** The Date header as sent, so history shows when THEY wrote, not when we read. */
  date: string;
  subject: string;
  contentType: string;
  autoSubmitted?: string | null;
  rfc822MessageId: string | null;
  inReplyTo: string | null;
  references: string[];
  snippet: string;
  /** Gmail's own API id for the message. */
  messageId: string;
  body: string;
  /** Machine-readable DSN fields and original headers, separate from reply text. */
  deliveryReport?: string;
  attachments: GmailAttachmentRef[];
  /** False when only a provider snippet, rather than a readable body, exists. */
  bodyAvailable?: boolean;
}

/** Observed mailbox evidence; SENT establishes acceptance, never delivery/read. */
export interface GmailMailboxMessage extends GmailInboundMessage {
  internalDate: string | null;
  labels: string[];
  /** False when only a provider snippet, rather than a readable body, exists. */
  bodyAvailable?: boolean;
}

function mailboxMessage(msg: {id?:string|null;threadId?:string|null;internalDate?:string|null;
  labelIds?:string[]|null;snippet?:string|null;payload?:GmailPart|null}):GmailMailboxMessage {
  const header=(name:string)=>inboundText(msg.payload?.headers?.find(h=>h.name?.toLowerCase()===name)?.value ?? "");
  const body=extractBodyText(msg.payload);
  return {messageId:msg.id ?? "",threadId:msg.threadId ?? "",internalDate:msg.internalDate ?? null,
    labels:msg.labelIds ?? [],from:header("from"),to:header("to"),cc:header("cc"),date:header("date"),
    subject:header("subject"),contentType:header("content-type"),autoSubmitted:header("auto-submitted") || null,
    rfc822MessageId:header("message-id") || null,inReplyTo:header("in-reply-to") || null,
    references:header("references").split(/\s+/).filter(Boolean),snippet:inboundText(msg.snippet ?? ""),
    body:body || inboundText(msg.snippet ?? ""),bodyAvailable:Boolean(body.trim()),
    deliveryReport:extractDeliveryReportText(msg.payload),attachments:collectAttachments(msg.payload)};
}

/** An attachment reference found on a message, before its bytes are fetched. */
export interface GmailAttachmentRef {
  filename: string;
  mimeType: string;
  attachmentId: string;
  size: number;
}

/**
 * Walk a payload for real file attachments.
 *
 * Inline images and the message's own body parts are skipped: a signature logo
 * is not a quote, and pulling every one of them would burn API calls and
 * memory for nothing.
 */
export function collectAttachments(
  payload: GmailPart | null | undefined
): GmailAttachmentRef[] {
  if (!payload) return [];
  const out: GmailAttachmentRef[] = [];
  const stack: GmailPart[] = [payload];
  while (stack.length) {
    const p = stack.shift()!;
    if (p.parts) stack.push(...p.parts);
    const id = p.body?.attachmentId;
    const name = p.filename ? inboundText(p.filename).trim() : "";
    if (!id || !name) continue;
    out.push({
      filename: name,
      mimeType: p.mimeType ?? "application/octet-stream",
      attachmentId: id,
      size: p.body?.size ?? 0,
    });
  }
  return out;
}

function decodeB64Url(data: string, part: GmailPart): string {
  const contentType = part.headers?.find((h) => h.name?.toLowerCase() === "content-type")?.value ?? "";
  const charset = /charset\s*=\s*["']?([^\s;"']+)/i.exec(contentType)?.[1];
  return decodeInboundText(Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64"), charset);
}

/** Walk a message payload for the best text body (text/plain, else stripped text/html). */
export function extractBodyText(payload: GmailPart | null | undefined): string {
  if (!payload) return "";
  const stack: GmailPart[] = [payload];
  let htmlFallback = "";
  while (stack.length) {
    const p = stack.shift()!;
    // An attached binary or forwarded message is not the enclosing reply body.
    const mime = p.mimeType?.split(";", 1)[0].trim().toLowerCase();
    const disposition = p.headers?.find(h => h.name?.toLowerCase() === "content-disposition")?.value;
    if (p.filename || mime === "message/rfc822" || /^\s*attachment\b/i.test(disposition ?? "")) continue;
    if (mime === "text/plain" && p.body?.data) {
      // A blank alternative does not rule out a complete HTML body.
      const text = decodeB64Url(p.body.data, p).trim();
      if (text) return text;
    }
    if (mime === "text/html" && p.body?.data && !htmlFallback) {
      htmlFallback = stripHtml(decodeB64Url(p.body.data, p));
    }
    if (p === payload && p.body?.data && (!mime || (mime.startsWith("text/") && mime !== "text/html" && mime !== "text/plain"))) {
      return decodeB64Url(p.body.data, p).trim();
    }
    if (p.parts) stack.push(...p.parts);
  }
  if (htmlFallback) return htmlFallback;
  return "";
}

/** Gmail puts the recipient/status in a sibling MIME part. Reading only the
 * human explanation discarded the fields needed to match delivery failures. */
export function extractDeliveryReportText(payload: GmailPart | null | undefined): string {
  if (!payload) return "";
  const parts = [payload];
  const text: string[] = [];
  while (parts.length) {
    const part = parts.shift()!;
    if (part.mimeType === "message/delivery-status" || part.mimeType === "text/rfc822-headers") {
      if (part.body?.data) text.push(decodeB64Url(part.body.data, part));
    }
    if (part.mimeType === "message/rfc822") {
      for (const original of part.parts ?? []) {
        const id = original.headers?.find((h) => h.name?.toLowerCase() === "message-id")?.value;
        if (id) text.push(`Original-Message-ID: ${inboundText(id)}`);
      }
      continue;
    }
    if (part.parts) parts.push(...part.parts);
  }
  return text.join("\n");
}

/**
 * HTML to text that still has paragraph boundaries.
 *
 * Quote stripping and a bare "Pass" both depend on a newline before `From:`
 * and before the signature. Dropping `<br>` and `</div>` used to glue the
 * refusal, the signature, and the quoted thread into one line.
 */
export function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\b[^>]*>/gi, "\n")
    .replace(/<\/(?:p|div|tr|li|h[1-6]|blockquote|table|pre)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const gmail = {
  configured: () => config.gmail.configured,

  /** Read-only identity attestation through the existing grant. No alternate grant/fallback. */
  async mailboxIdentity(orgId:string):Promise<{ok:true;email:string}|{ok:false;error:string}> {
    const client=await gmailClient(orgId,true);
    if(!client)return {ok:false,error:"No mailbox is connected."};
    try {
      await reserveGmailQuota(orgId,1);
      const profile=await client.users.getProfile({userId:"me"});
      const email=singleMailbox(profile.data.emailAddress ?? "");
      return email?{ok:true,email}:{ok:false,error:"Google did not identify the connected mailbox."};
    }catch{return {ok:false,error:"The existing mailbox identity could not be read. No history was imported."};}
  },

  /** One bounded Sent page. A failed/partial read never silently advances its cursor. */
  async fetchSentMailbox(since:number,orgId:string,sender:string|string[],pageToken?:string|null):Promise<{
    messages:GmailMailboxMessage[];nextPageToken?:string;error?:string;
  }> {
    const client=await gmailClient(orgId,true);
    if(!client)return {messages:[],error:"No mailbox is connected."};
    const requested=Array.isArray(sender)?sender:[sender];
    const addresses=requested.map(singleMailbox);
    if(!addresses.length || addresses.length>100 || addresses.some(a=>!a) || !Number.isSafeInteger(since) || since<1)
      return {messages:[],error:"The sending identity or history cursor is invalid."};
    const from=addresses.map(a=>`from:"${a}"`);
    const identity=from.length===1?from[0]:`{${from.join(" ")}}`;
    try {
      const remainder=decodeGmailRemainder(pageToken ?? undefined);
      let ids:string[],next:string|undefined;
      if(remainder){ids=remainder.ids;next=remainder.next;}
      else {
        await reserveGmailQuota(orgId,5);
        const list=await client.users.messages.list({userId:"me",q:`in:sent -in:trash ${identity} after:${since}`,
          maxResults:25,...(pageToken?{pageToken}:{})});
        ids=(list.data.messages ?? []).flatMap(m=>m.id?[m.id]:[]);next=list.data.nextPageToken ?? undefined;
      }
      const messages:GmailMailboxMessage[]=[];
      const count=ids.length ? (await reserveGmailQuota(orgId,ids.length*20,20))/20 : 0;
      for(let i=0;i<count;i++) {
        try {messages.push(mailboxMessage((await client.users.messages.get({userId:"me",id:ids[i],format:"full"})).data));}
        catch(e) {
          if((e as {code?:number}).code===404)continue;
          return {messages,error:"A Sent message could not be read; the scan was not completed.",nextPageToken:encodeGmailRemainder({ids:ids.slice(i),next})};
        }
      }
      if(count<ids.length)next=encodeGmailRemainder({ids:ids.slice(count),next});
      return {messages,...(next?{nextPageToken:next}:{})};
    }catch{return {messages:[],error:"Sent history could not be read through the existing connection or allowance. Its cursor was preserved."};}
  },

  /** Full messages only from an already-owned thread; no attachments are downloaded. */
  async readMailboxThread(threadId:string,orgId:string):Promise<{messages:GmailMailboxMessage[];error?:string}> {
    const client=await gmailClient(orgId,true);
    if(!client)return {messages:[],error:"No mailbox is connected."};
    try {
      await reserveGmailQuota(orgId,20);
      const thread=await client.users.threads.get({userId:"me",id:threadId,format:"full"});
      const messages=thread.data.messages ?? [];
      if(messages.length>500)return {messages:[],error:"This thread exceeds the bounded history read. Review it explicitly; no messages were silently omitted."};
      return {messages:messages.map(mailboxMessage)};
    }catch{return {messages:[],error:"The existing mailbox thread could not be read. No alternate connection was used."};}
  },

  async isConnected(orgId?: string): Promise<boolean> {
    return (await gmailClient(orgId)) != null;
  },

  /**
   * Whether the stored grant can still get an access token from Google.
   *
   * Unlike `isConnected`, which only says a row with a refresh token exists,
   * this catches the common dead connection: a grant the user revoked, or one
   * that expired. It asks Google directly and changes nothing here, neither the
   * stored status nor anything else, which is what makes it usable as a public
   * signal: no request, for any address, can move it. A failure recorded by a
   * send is deliberately not consulted, because sends only happen for addresses
   * that have accounts.
   */
  async canAuthenticate(orgId?: string, opts?: { fresh?: boolean }): Promise<boolean> {
    const org = await resolveOrg(orgId);
    if (!org) return false;
    const cached = authProbeCache.get(org);
    if (!opts?.fresh && cached && Date.now() - cached.at < AUTH_PROBE_TTL_MS) return cached.ok;

    const refresh = (await getRefreshGrant(org))?.refresh;
    let ok = false;
    if (refresh) {
      const client = oauthClient();
      client.setCredentials({ refresh_token: refresh });
      ok = await client
        .getAccessToken()
        .then((res) => Boolean(res?.token))
        .catch((err) => {
          console.error(`[gmail] auth probe failed for org ${org}: ${(err as Error).message}`);
          return false;
        });
    }
    authProbeCache.set(org, { ok, at: Date.now() });
    return ok;
  },

  /** Connected address and health for one tenant, for the settings UI. */
  async connection(orgId?: string): Promise<{
    connected: boolean;
    email: string | null;
    status: string;
    lastError: string | null;
    /** The chosen "Send mail as" address, or null to use the authorized one. */
    sendAs: string | null;
  }> {
    const org = await resolveOrg(orgId);
    if (!org) {
      return { connected: false, email: null, status: "none", lastError: null, sendAs: null };
    }
    const row = await queryOne<{
      email: string | null;
      status: string;
      last_error: string | null;
      send_as: string | null;
      data: { refresh_token?: string };
    }>(
      `select email, status, last_error, send_as, data from integration_tokens
        where provider = 'gmail' and org_id = $1`,
      [org]
    );
    if (!row || !readRefreshToken(row.data)) {
      return { connected: false, email: null, status: "none", lastError: null, sendAs: null };
    }
    return {
      // "revoked" means the grant is gone even though a row still exists, so
      // the UI must prompt a reconnect rather than claim it is working.
      connected: row.status !== "revoked",
      email: row.email,
      status: row.status,
      lastError: row.last_error,
      sendAs: row.send_as,
    };
  },

  /**
   * Every address Google will let this mailbox send as.
   *
   * Read from Gmail rather than typed by the operator, because Gmail is the
   * only authority on it: an address it has not verified is refused at send
   * time, and an operator who can type freely will eventually type one.
   * Unverified aliases are dropped from the list for the same reason.
   *
   * Never throws. A failure is returned as text the settings page can show,
   * because the alternative is a page that renders no addresses and no reason.
   */
  async sendAsAddresses(
    orgId?: string,
    opts?: { refresh?: boolean; storedOnly?: boolean }
  ): Promise<GmailSendAsList> {
    const org = await resolveOrg(orgId);
    if (!org) return { ok: false, error: "No organization in context." };
    if (opts?.refresh) sendAsCache.delete(org);
    const cached = sendAsCache.get(org);
    if (cached && Date.now() - cached.at < SEND_AS_TTL_MS) return cached.list;

    const client = await gmailClient(org,opts?.storedOnly);
    if (!client) {
      return { ok: false, error: "No inbox is connected, so there is nothing to send as yet." };
    }

    let list: GmailSendAsList;
    try {
      await reserveGmailQuota(org, 1);
      const res = await client.users.settings.sendAs.list({ userId: "me" });
      const options = (res.data.sendAs ?? [])
        .filter((s) => {
          // The primary address needs no verification; it IS the account.
          if (s.isPrimary) return true;
          return s.verificationStatus === "accepted";
        })
        .map((s) => ({
          address: (s.sendAsEmail ?? "").trim(),
          displayName: s.displayName?.trim() || null,
          isPrimary: Boolean(s.isPrimary),
        }))
        .filter((s) => s.address);
      list = { ok: true, options };
    } catch (e) {
      const message = (e as Error).message ?? "Unknown error";
      // A grant made before this feature shipped can lack the settings scope.
      // Say what fixes it rather than reporting Google's wording.
      const scope = /insufficient|scope|permission|403/i.test(message);
      list = {
        ok: false,
        error: scope
          ? "Your Google connection does not include permission to read your verified sending addresses. Click Reconnect Google Inbox above to grant it."
          : `Google could not list your verified sending addresses: ${message}`,
      };
    }

    sendAsCache.set(org, { at: Date.now(), list });
    return list;
  },

  /**
   * Point this tenant's outgoing mail at one of its verified addresses.
   *
   * The address is checked against Google's list here, at the write, rather
   * than trusted from the form: this is the one place a sending identity can
   * be set, so it is the one place the check has to hold.
   */
  async setSendAs(
    address: string | null,
    orgId?: string
  ): Promise<{ ok: true; sendAs: string | null } | { ok: false; error: string }> {
    const org = await resolveOrg(orgId);
    if (!org) return { ok: false, error: "No organization in context." };

    let value: string | null = null;
    if (address && address.trim()) {
      const wanted = address.trim().toLowerCase();
      const list = await this.sendAsAddresses(org, { refresh: true });
      if (!list.ok) return { ok: false, error: list.error };
      const match = list.options.find((o) => o.address.toLowerCase() === wanted);
      if (!match) {
        return {
          ok: false,
          error:
            "Google has not verified that address for this mailbox, so mail sent from it would be refused. Add it in Gmail under Settings, Accounts, Send mail as, then try again.",
        };
      }
      value = match.address;
    }

    await query(
      `update integration_tokens set send_as = $2, updated_at = now()
        where provider = 'gmail' and org_id = $1`,
      [org, value]
    );
    return { ok: true, sendAs: value };
  },

  /** Check the current grant, including deployment overrides, before a send. */
  async verifiedSender(from: string, orgId: string, fresh = false): Promise<
    { ok: true; from: string } | { ok: false; error: string }
  > {
    const address = from === "me" ? null : singleMailbox(from);
    if (from !== "me" && !address) {
      return { ok: false, error: "The sending address is invalid. Choose one verified Gmail address. Nothing was sent." };
    }
    const list = await this.sendAsAddresses(orgId, { refresh: fresh });
    if (!list.ok) return { ok: false, error: `${list.error} Nothing was sent.` };
    const match = list.options.find((item) => from === "me"
      ? item.isPrimary : item.address.toLowerCase() === address!.toLowerCase());
    if (!match) {
      return { ok: false, error: "Google has not verified the selected sending address for this mailbox. Check Gmail Send mail as settings. Nothing was sent." };
    }
    return { ok: true, from: from === "me" ? match.address : from };
  },

  /** Forget a tenant's connection. Their inbox is untouched at Google. */
  async disconnect(orgId?: string): Promise<void> {
    const org = await resolveOrg(orgId);
    if (!org) return;
    await query(
      `delete from integration_tokens where provider = 'gmail' and org_id = $1`,
      [org]
    );
    sendAsCache.delete(org);
    authProbeCache.delete(org);
  },

  async send(
    params: SendEmailParams
  ): Promise<GmailSendResult> {
    // Nothing reaches a real inbox from a development process.
    //
    // This is the lowest point every sender passes through: tenant outreach,
    // platform system mail (password resets, digests, alerts), and backlink
    // outreach all end up here. Guarding a caller instead would protect one of
    // them and quietly leave the others live, which is exactly what happened
    // when the workspace shared production's database and its worker was
    // emailing real subcontractors.
    //
    // No exemption for the test suite: tests that mock this module never reach
    // this line, and a test that does reach it is attempting a real send.
    if (config.database.isIsolatedDev && !config.email.allowRealSendsFromDev) {
      return {
        disabled: true,
        error:
          "Blocked: this is the development environment, which does not send real email. Set ALLOW_REAL_EMAIL_FROM_DEV to test delivery deliberately.",
      };
    }
    const { withProspectiveDispatch, ProspectiveBlockedError } = await import('../prospective-boundary');
    return withProspectiveDispatch<GmailSendResult>('mail', async () => {
    const org = await resolveOrg(params.orgId);
    const { isAutomationStopped, AUTOMATION_PAUSED_ERROR } = await import("../app-settings");
    const stopped = org
      ? await import("../tenant-context").then(({ runWithOrg }) =>
          runWithOrg(org, () => isAutomationStopped())
        )
      : await isAutomationStopped();
    if (stopped) {
      return { disabled: true, error: AUTOMATION_PAUSED_ERROR };
    }
    // Same choke point as the pause, and independent of it. A night or
    // weekend run whose pause switch is OFF still must not reach Gmail.
    // transactional is only platform system mail (password resets, digests,
    // alerts). The zone is the recipient's stored state/city when that is
    // one solid US zone, else this account's organizations.timezone, else
    // America/Boise. Intl reads that zone. Not the process clock, and not
    // America/Denver.
    if (!params.transactional) {
      const { outreachWindowRefusal } = await import("../domain/outreach-send-window");
      const { outreachSendZoneFor } = await import("../domain/account-timezone");
      const zone = await outreachSendZoneFor({
        orgId: org,
        subcontractorId: params.subcontractorId,
      });
      const held = outreachWindowRefusal(new Date(), zone);
      if (held) return held;
    }
    const client = await gmailClient(org ?? undefined);
    if (!client) return { disabled: true };
    // params.from overrides GMAIL_SENDER so the outreach transport can lock
    // the sender to the address chosen for this tenant regardless of which
    // account is OAuth'd. Declared outside the try so a refusal can name it.
    const from = params.from ?? (config.gmail.sender || "me");
    let providerAttempted = false;
    try {
      const sender = await this.verifiedSender(from, org!, true);
      if (!sender.ok) return { disabled: true, error: sender.error };
      await reserveGmailQuota(org!, 120);
      const raw = buildGmailRawMessage(params, sender.from);
      const identity = clientIdentities.get(client);
      if (identity?.connectionGeneration) {
        const current = await queryOne<{connection_generation:string;status:string}>(
          "select connection_generation,status from integration_tokens where provider='gmail' and org_id=$1",[org]);
        if (!current || current.connection_generation !== identity.connectionGeneration || current.status === 'revoked')
          return {outcome:'not_attempted',disabled:true,error:'The connected mailbox changed before the send. No provider attempt was made; review the current sender before retrying.'};
      }
      await params.beforeProviderSend?.(sender.from,identity);
      providerAttempted = true;
      const res = await client.users.messages.send({
        userId: "me",
        // threadId keeps the reply in the same conversation in the sender's
        // own mailbox, which is what the in-app thread view reads back.
        requestBody: { raw, ...(params.threadId ? { threadId: params.threadId } : {}) },
      });

      /**
       * Read back the RFC822 Message-ID, which is NOT the Gmail API id.
       *
       * `res.data.id` is Gmail's internal handle ("18f2a3b..."). The
       * In-Reply-To / References headers that make a RECIPIENT's mail client
       * thread a follow-up must carry the real Message-ID
       * ("<CAF...@mail.gmail.com>"), and Gmail assigns that itself at send
       * time. Without it we can only thread inside our own mailbox: a
       * subcontractor on Outlook would see every follow-up as a brand new,
       * context-free email. One metadata read is cheap next to that.
       */
      let rfc822MessageId: string | undefined;
      if (res.data.id) {
        try {
          const meta = await client.users.messages.get({
            userId: "me",
            id: res.data.id,
            format: "metadata",
            metadataHeaders: ["Message-ID"],
          });
          rfc822MessageId =
            meta.data.payload?.headers?.find(
              (h) => (h.name ?? "").toLowerCase() === "message-id"
            )?.value ?? undefined;
        } catch (err) {
          /*
           * The message is already sent, so this cannot be an error -- but it
           * must not be silent either, which is what it was.
           *
           * A grant issued before gmail.readonly joined GMAIL_SCOPES cannot
           * read the message back. The send succeeds, this throws, and the
           * column is null forever: every later follow-up then goes out with
           * no In-Reply-To, and the subcontractor sees a brand new
           * conversation each time. Nothing anywhere reported it. Recorded
           * now, and recovered at follow-up time by threadMessageId().
           */
          console.warn(
            `[gmail] sent, but could not read back the Message-ID (${(err as Error).message}). ` +
              "Recipient-side threading for later follow-ups will be recovered from the thread."
          );
        }
      }
      return {
        outcome: res.data.id ? "accepted" : "unknown",
        messageId: res.data.id ?? undefined,
        threadId: res.data.threadId ?? undefined,
        rfc822MessageId,
      };
    } catch (err) {
      const message = describeSendFailure((err as Error).message, from);
      if (org) await markConnectionError(org, message, clientGenerations.get(client) ?? null);
      return { error: message, outcome: gmailFailureOutcome(err, providerAttempted) };
    }
    }, result => result.outcome !== 'unknown').catch(error => {
      if (error instanceof ProspectiveBlockedError) return {disabled:true,outcome:'not_attempted' as const,error:error.message};
      throw error;
    });
  },

  /**
   * Recover the RFC822 Message-ID and reference chain from a thread.
   *
   * This is the repair for every conversation whose Message-ID was never
   * captured at send time -- a grant issued before gmail.readonly was
   * requested, a transient failure of the read-back, or a row written by an
   * older version of this code. Without it those threads are permanently
   * un-followable on the recipient's side: we know the Gmail threadId, so the
   * follow-up groups correctly in OUR mailbox and looks fine to us, while the
   * subcontractor receives an unconnected email every time.
   *
   * Automated follow-ups prefer our newest message. A manual conversation
   * reply asks for the newest message from either side. Returns nulls rather
   * than throwing so the caller can hold or fall back with a visible reason.
   */
  /**
   * Did a message to this address with this subject leave this mailbox after
   * the given moment? The Sent folder is the only authority on a send whose
   * outcome was never recorded (a process that died between the provider
   * call and the receipt write, or a mailbox call that timed out). The hold
   * sweep uses the answer to settle that row without sending anything.
   *
   * "unavailable" is not "not found": a disconnected or throttled mailbox
   * proves nothing either way, and the caller leaves the row alone.
   */
  async findSentMessage(
    orgId: string,
    match: { to: string; subject: string; afterEpochSec: number; intentId?: string }
  ): Promise<
    | { status: "found"; messageId: string; threadId: string | null; rfc822MessageId: string | null }
    | { status: "not_found" }
    | { status: "unavailable"; reason: string }
  > {
    const client = await gmailClient(orgId);
    if (!client) return { status: "unavailable", reason: "The mailbox is not connected." };
    const address = match.to.trim().toLowerCase();
    const subject = match.subject.trim();
    if (!address || !subject) return { status: "not_found" };
    try {
      // The search is the coarse filter; the headers below are the proof.
      // Quotes inside the subject would end the phrase early, so they become
      // spaces and the exact subject is compared on the header instead.
      const phrase = subject.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim();
      const q = `in:sent to:${address} subject:"${phrase}" after:${Math.max(0, Math.floor(match.afterEpochSec))}`;
      await reserveGmailQuota(orgId, 5);
      const list = await client.users.messages.list({ userId: "me", q, maxResults: 5 });
      const ids = (list.data.messages ?? []).flatMap((m) => (m.id ? [m.id] : []));
      for (const id of ids) {
        await reserveGmailQuota(orgId, 20);
        const meta = await client.users.messages.get({
          userId: "me",
          id,
          format: "metadata",
          metadataHeaders: ["To", "Subject", "Message-ID", "X-Brostco-Intent-ID"],
        });
        const header = (name: string) =>
          meta.data.payload?.headers?.find((h) => (h.name ?? "").toLowerCase() === name)?.value ?? "";
        const toHeader = header("to").toLowerCase();
        const subjectHeader = header("subject").trim();
        if (!toHeader.includes(address)) continue;
        if (match.intentId && header("x-brostco-intent-id") !== match.intentId) continue;
        if (subjectHeader.toLowerCase() !== subject.toLowerCase()) continue;
        return {
          status: "found",
          messageId: id,
          threadId: meta.data.threadId ?? null,
          rfc822MessageId: header("message-id") || null,
        };
      }
      return { status: "not_found" };
    } catch (err) {
      const reason = (err as Error).message;
      console.warn(`[gmail] could not read Sent for org ${orgId}: ${reason}`);
      return { status: "unavailable", reason };
    }
  },

  /** Read the actual thread; uncertain/missing state never permits an automatic acknowledgment. */
  async declineThreadUnchanged(orgId:string, expected:{threadId:string;messageId:string;rfc822MessageId:string;sender:string}):Promise<boolean> {
    if (!expected.threadId || !expected.messageId || !expected.rfc822MessageId) return false;
    const client = await gmailClient(orgId);
    if (!client) return false;
    try {
      await reserveGmailQuota(orgId,40);
      const response = await client.users.threads.get({userId:"me",id:expected.threadId,format:"metadata",
        metadataHeaders:["Message-ID","From","Auto-Submitted"]});
      const messages = response.data.messages ?? [];
      const target = messages.find(m=>m.id === expected.messageId);
      if (!target || (target.labelIds ?? []).includes("SENT")) return false;
      const header = (name:string)=>target.payload?.headers?.find(h=>h.name?.toLowerCase()===name)?.value ?? "";
      const address = (value:string)=>(value.match(/<([^>]+)>/)?.[1] ?? value).trim().toLowerCase();
      if (header("message-id") !== expected.rfc822MessageId || address(header("from")) !== address(expected.sender) ||
        (header("auto-submitted") && header("auto-submitted").toLowerCase() !== "no")) return false;
      const at = Number(target.internalDate);
      return Number.isFinite(at) && at > 0 && messages.every(m=>m.id===target.id ||
        (Number.isFinite(Number(m.internalDate)) && Number(m.internalDate)>0 && Number(m.internalDate)<at));
    } catch { return false; }
  },

  async threadMessageId(
    threadId: string,
    orgId?: string,
    opts: { preferLatestSent?: boolean } = {}
  ): Promise<{ rfc822MessageId: string | null; references: string[] }> {
    const empty = { rfc822MessageId: null, references: [] as string[] };
    if (!threadId) return empty;
    const client = await gmailClient(orgId);
    if (!client) return empty;
    try {
      await reserveGmailQuota((await resolveOrg(orgId))!, 40);
      const res = await client.users.threads.get({
        userId: "me",
        id: threadId,
        format: "metadata",
        metadataHeaders: ["Message-ID", "References", "From"],
      });
      const messages = res.data.messages ?? [];
      const chain: string[] = [];
      let latestOurs: string | null = null;
      for (const m of messages) {
        const header = (name: string) =>
          m.payload?.headers?.find((h) => (h.name ?? "").toLowerCase() === name)?.value ?? "";
        const id = header("message-id");
        if (id) chain.push(id);
        // SENT labels our own messages reliably, including ones sent from the
        // web client by a human rather than by this system.
        if (id && (m.labelIds ?? []).includes("SENT")) latestOurs = id;
      }
      return {
        // An automated follow-up answers our last request, while a person
        // replying from the conversation view answers the newest message from
        // either side. The caller knows which operation it is performing.
        rfc822MessageId:
          opts.preferLatestSent === false
            ? chain[chain.length - 1] ?? null
            : latestOurs ?? chain[chain.length - 1] ?? null,
        references: [...new Set(chain)],
      };
    } catch (err) {
      console.warn(`[gmail] could not read thread ${threadId}: ${(err as Error).message}`);
      return empty;
    }
  },

  /**
   * Download one attachment's bytes.
   *
   * Size-capped: a subcontractor's quote is a few pages, and pulling a 40 MB
   * scan into memory inside a polling loop would take the worker down.
   */
  async getAttachment(
    messageId: string,
    attachmentId: string,
    orgId?: string,
    maxBytes = 10 * 1024 * 1024
  ): Promise<Buffer | null> {
    const client = await gmailClient(orgId);
    if (!client) return null;
    try {
      await reserveGmailQuota((await resolveOrg(orgId))!, 20);
      const res = await client.users.messages.attachments.get({
        userId: "me",
        messageId,
        id: attachmentId,
      });
      const data = res.data.data;
      if (!data) return null;
      const buf = Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64");
      return buf.length > maxBytes ? null : buf;
    } catch {
      // A failed attachment must not lose the reply itself.
      return null;
    }
  },

  /**
   * Detect replies since a given time. Returns messages that are inbound (not
   * from us) grouped by threadId, so the Outreach agent can mark subs responsive.
   */
  async fetchReplies(
    sinceEpochSec: number,
    orgId?: string,
    options: { pageToken?: string } = {}
  ): Promise<{
    disabled?: boolean;
    /**
     * The poll FAILED; the empty reply list is not "nobody wrote back".
     * Callers must treat this as an outage: a revoked grant that only ever
     * surfaced here once read as "0 matched" for weeks while quotes piled up
     * unread in the inbox.
     */
    error?: string;
    /**
     * This run hit the per-poll ceiling and there is more waiting. The replies
     * returned are still real and must still be processed; the next run picks
     * up the remainder from the same cursor.
     */
    truncated?: boolean;
    /** Continue the same bounded mailbox walk on the next scheduled run. */
    nextPageToken?: string;
    /** Completed messages are usable, but an interrupted page needs another pass. */
    partialError?: string;
    replies: GmailInboundMessage[];
  }> {
    const client = await gmailClient(orgId);
    if (!client) return { disabled: true, replies: [] };
    try {
      /*
       * What this query has to be right about, and was not.
       *
       * `in:inbox` assumed every reply lands in the inbox. A tenant filter
       * that labels-and-archives contractor mail, or a first-time sender that
       * Gmail drops in spam, puts a real quote somewhere this never looked --
       * and a reply we never fetch is a reply that does not exist. Matching
       * still requires the sender to be a subcontractor we actually emailed,
       * so widening the net cannot pull in strangers; it can only stop losing
       * our own conversations. Sent, drafts, chats and trash are excluded
       * because they are ours, unsent, not mail, and discarded respectively.
       *
       * `newer_than:7d` sat on top of the caller's own `after:` cursor and
       * quietly overrode it. The cursor exists precisely so an engine that was
       * down for a while catches up on what it missed; capping at seven days
       * means an outage longer than that loses every reply in the gap
       * permanently, with nothing to show it happened. The cursor is the
       * authority on how far back to look.
       */
      const q = `-in:sent -in:draft -in:chats -in:trash -from:me after:${sinceEpochSec}`;
      const replies: GmailInboundMessage[] = [];
      /*
       * And it read one page of fifty and stopped. Fifty is a quiet morning;
       * a busy mailbox, or the first poll after any pause, exceeds it easily,
       * and everything past the fiftieth message was dropped without a word.
       * Paginate, with a ceiling so one enormous backlog cannot hold the
       * worker in this loop forever -- and when the ceiling IS hit, say so,
       * because a silent truncation here is indistinguishable from silence.
       */
      const org = (await resolveOrg(orgId))!;
      const remainder = decodeGmailRemainder(options.pageToken);
      let ids: string[];
      let next: string | undefined;
      if (remainder) {
        ids = remainder.ids;
        next = remainder.next;
      } else {
        await reserveGmailQuota(org, 5);
        const list = await client.users.messages.list({
          userId: "me", q, maxResults: REPLY_FETCH_CAP,
          ...(options.pageToken ? { pageToken: options.pageToken } : {}),
        });
        ids = (list.data.messages ?? []).flatMap((m) => m.id ? [m.id] : []);
        next = list.data.nextPageToken ?? undefined;
      }
      let readCount = ids.length;
      if (ids.length) {
        // Use the remaining allowance instead of repeatedly refusing a full
        // page while ordinary sends are using part of the mailbox quota.
        readCount = (await reserveGmailQuota(org, ids.length * 20, 20)) / 20;
      }
      for (let index = 0; index < readCount; index += 1) {
        try {
          const msg = await client.users.messages.get({ userId: "me", id: ids[index], format: "full" });
          const header = (name: string) => inboundText(
            msg.data.payload?.headers?.find(
              (h) => (h.name ?? "").toLowerCase() === name
            )?.value ?? "");
          const plainBody = extractBodyText(msg.data.payload);
          replies.push({
            threadId: msg.data.threadId ?? "",
            from: header("from"),
            to: header("to"),
            cc: header("cc"),
            date: header("date"),
            // A delivery-status report is not a reply, and telling them apart
            // needs the Content-Type report-type and the subject line.
            subject: header("subject"),
            contentType: header("content-type"),
            autoSubmitted: header("auto-submitted") || null,
            /*
             * The reference chain. This is the only correlation signal that
             * belongs to the MESSAGE rather than to our copy of it: Gmail's
             * threadId is an artefact of one mailbox's grouping, and a sender
             * address is shared by every conversation we have ever had with a
             * firm. In-Reply-To names the exact email being answered.
             */
            rfc822MessageId: header("message-id") || null,
            inReplyTo: header("in-reply-to") || null,
            references: header("references")
              ? header("references").split(/\s+/).filter(Boolean)
              : [],
            snippet: inboundText(msg.data.snippet ?? ""),
            messageId: msg.data.id ?? "",
            body: plainBody || inboundText(msg.data.snippet ?? ""),
            bodyAvailable: Boolean(plainBody.trim()),
            deliveryReport: extractDeliveryReportText(msg.data.payload),
            attachments: collectAttachments(msg.data.payload as GmailPart),
          });
        } catch (err) {
          // Deleted between listing and reading: there is no reply left to capture.
          if ((err as { response?: { status?: number }; code?: number }).response?.status === 404 ||
              (err as { code?: number }).code === 404) continue;
          const message = (err as Error).message || "Gmail poll failed";
          await markConnectionError(org, message, clientGenerations.get(client) ?? null);
          if (!replies.length) return { replies: [], error: message };
          return { replies, truncated: true,
            nextPageToken: encodeGmailRemainder({ ids: ids.slice(index), next }), partialError: message };
        }
      }
      // A successful read supersedes an old temporary quota error, but cannot
      // clear revoked authentication or an unrelated sending failure.
      await query(`update integration_tokens set status='connected',last_error=null,updated_at=now()
        where provider='gmail' and org_id=$1 and connection_generation=$2::uuid
          and status='error' and last_error ~* '(quota|rate.?limit)'`, [org,clientGenerations.get(client) ?? null]);
      if (readCount < ids.length) next = encodeGmailRemainder({ ids: ids.slice(readCount), next });
      return next ? { replies, truncated: true, nextPageToken: next } : { replies };
    } catch (err) {
      const message = (err as { message?: string }).message ?? "Gmail poll failed";
      // Record the failure on the connection the same way a failed SEND does,
      // so a revoked grant flips integration_tokens.status and the settings
      // page (and the pipeline pulse) tell the operator to reconnect.
      const org = await resolveOrg(orgId);
      if (org) await markConnectionError(org, message, clientGenerations.get(client) ?? null);
      return { replies: [], error: message };
    }
  },
};
