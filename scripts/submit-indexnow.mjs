/** Compatibility entry point for build.sh and existing deployment jobs.
 * The shared publisher checks the live ownership file and XML sitemap,
 * rejects undeclared URLs and bounds every request. No second key here.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const publisher = fileURLToPath(new URL("./seo/indexnow-submit.ts", import.meta.url));
const result = spawnSync(
  process.execPath,
  ["--import", "tsx", publisher, ...process.argv.slice(2)],
  { stdio: "inherit", env: { ...process.env, APP_URL: "https://brostco.com" } },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
