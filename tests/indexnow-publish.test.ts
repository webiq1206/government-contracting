import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";

test("deployment uses the shared public catalog and keeps dry runs offline", () => {
  const run = spawnSync(process.execPath, ["scripts/submit-indexnow.mjs", "--dry-run"], {
    encoding: "utf8", env: { ...process.env, APP_URL: "http://localhost:3000" }, timeout: 15000,
  });
  expect(run.status, run.stderr).toBe(0);
  expect(run.stdout).toContain("https://brostco.com/privacy");
  expect(run.stdout).toContain("https://brostco.com/signup");
  expect(run.stdout).not.toContain("localhost");
  expect(run.stdout).not.toContain("/admin/");
  expect(run.stdout).toContain("nothing submitted");
}, 20000);
