import { DISALLOWED_PREFIXES } from "./public-routes";

// Accept only literal workspace paths. Never redirect through a supplied URL,
// an API, an authentication screen, a token-bearing link or a checkout return.
const excluded = new Set([
  "/api/",
  "/theme-qa",
  "/billing/",
  "/login",
  "/setup",
  "/forgot-password",
  "/reset-password",
  "/invite",
  "/vendor/",
  "/d/",
]);
const workspace = DISALLOWED_PREFIXES.filter(
  ({ prefix }) => !excluded.has(prefix),
);

// Resume only fixed view choices. Search terms, contacts, cursors and tokens stay out of login URLs.
const choices: Record<string, Record<string, readonly string[]>> = {
  "/pipeline": { view: ["list", "lanes", "stages", "table"], tier: ["pursue", "review", "dismiss"], closed: ["1"] },
  "/communications": { filter: ["needs_review", "send_review", "unread", "needs_reply", "draft", "delivery_failed", "overdue", "awaiting_them", "resolved", "all"] },
  "/communications/history": { status: ["all", "sent", "delivered", "delayed", "queued", "attempting", "refused", "unknown", "replied", "received", "held", "draft", "other"] },
  "/admin/accounts": { access: ["full", "trial", "none"], billing: ["comped", "paying", "none"], plan: ["founding", "standard", "none"], suspended: ["1"], trial: ["1"], noowner: ["1"], kind: ["all", "internal", "test"] },
};

export function resumeView(path: string, params: URLSearchParams): string {
  const safe = new URLSearchParams();
  for (const [key, values] of Object.entries(choices[path] ?? {})) {
    const entries = params.getAll(key);
    if (entries.length === 1 && values.includes(entries[0])) safe.set(key, entries[0]);
  }
  return safe.size ? path + "?" + safe.toString() : path;
}

export function loginDestination(next: unknown): string {
  if (typeof next !== "string" || next.length > 512) return "/today";
  const [path, query] = next.split("?");
  if (
    resumeView(path, new URLSearchParams(query)) !== next ||
    !/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(path)
  ) {
    return "/today";
  }
  return workspace.some(
    ({ prefix }) => path === prefix || path.startsWith(prefix + "/"),
  )
    ? next
    : "/today";
}
