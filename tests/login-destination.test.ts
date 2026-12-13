import { it, expect } from "vitest";
import { loginDestination } from "../lib/domain/login-destination";

it.each([
  "/opportunity/abc-123/requirements",
  "/communications/history",
  "/settings/billing",
  "/admin/accounts",
  "/admin/accounts?kind=test",
  "/communications/history?status=sent",
  "/pipeline?view=table&tier=review",
])("resumes %s after authentication", (path) => {
  expect(loginDestination(path)).toBe(path);
});
it.each([
  null,
  undefined,
  ["/admin"],
  "//outside.test",
  "https://outside.test",
  "/admin/../login",
  "/settings%2fprofile",
  "/login",
  "/settings\\evil",
  "/api/automation",
  "/vendor/private",
  "/billing/success",
  "/adminfake",
  "/communications/history?status=sent&q=private",
  "/pipeline?view=list?extra",
  "/pipeline?view=list&view=table",
  "/communications?filter=bad",
  "/settings?url=//external.test",
  "/login#test",
  "/theme-qa",
  "/contracts//bad",
])("rejects unsafe or non-workspace destinations %#", (path) => {
  expect(loginDestination(path)).toBe("/today");
});
