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

export function loginDestination(next: unknown): string {
  if (
    typeof next !== "string" ||
    next.length > 512 ||
    !/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(next)
  ) {
    return "/today";
  }
  return workspace.some(
    ({ prefix }) => next === prefix || next.startsWith(prefix + "/"),
  )
    ? next
    : "/today";
}
