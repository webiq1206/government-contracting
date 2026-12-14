/**
 * Cron scheduler, ticks once per minute and enqueues jobs for any agent whose
 * cron expression matches the current minute. Enqueuing (not direct execution)
 * keeps scheduling backend-agnostic and lets the queue provide retries/isolation.
 * A singletonKey per minute prevents duplicate enqueues if two ticks overlap.
 */
import { cronMatches, isValidCron } from "../lib/cron";
import { enqueue } from "../lib/queue";
import { scheduledAgents } from "../lib/agents/registry";
import { ALWAYS_ON_SCHEDULED } from "../lib/agents/always-on";
import { config } from "../lib/config";
import { getPlatformAutomationState } from "../lib/app-settings";

import { schedulerPaused } from "../lib/boot-step";

let lastCheckAt: string | null = null;
let lastFailureAt: string | null = null;
let failedTicks = 0;
let lastFailure: "switch" | "enqueue" | "tick" | null = null;

export function schedulerStatus() {
  return { lastCheckAt, lastFailureAt, failedTicks, lastFailure };
}

let timer: NodeJS.Timeout | null = null;

export function startScheduler(): () => void {
  const schedule = scheduledAgents().filter(
    (s) =>
      ALWAYS_ON_SCHEDULED.has(s.agent.name) ||
      !config.worker.disabledAgents.includes(s.agent.name)
  );

  // Catch a typo'd cron at boot rather than letting it silently never fire.
  for (const { agent, cron } of schedule) {
    if (!isValidCron(cron)) {
      console.error(`[scheduler] INVALID cron for ${agent.name}: "${cron}", it will never run.`);
    }
  }

  console.log(
    `[scheduler] ${schedule.length} scheduled job(s): ${schedule
      .map((s) => `${s.agent.name}(${s.cron})`)
      .join(", ")}`
  );

  // Log pause/resume transitions once instead of spamming every skipped tick.
  let wasPaused = false;

  async function tick() {
    // Only the platform kill switch can stop a platform-wide scheduler. Each
    // job resolves its owning organization and checks that account's switch in
    // enqueue and again in the runner. Reading an account-scoped setting here,
    // before there is an account context, used the founding tenant's switch.
    const paused = await schedulerPaused(() => getPlatformAutomationState({ fresh: true }))
      .catch((error) => {
        failed("switch", error);
        return null;
      });
    if (paused === null) return;
    lastCheckAt = new Date().toISOString();
    if (paused !== wasPaused) {
      console.log(`[scheduler] automation ${paused ? "PAUSED" : "RESUMED"} by operator`);
      wasPaused = paused;
    }
    if (paused) return;

    const now = new Date();
    // Stamp uses the SAME clock the cron matcher uses (local time) so the
    // per-minute dedupe key lines up with the minute the cron actually matched.
    const stamp = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}`;
    let enqueueFailed = false;
    for (const { agent, cron } of schedule) {
      if (cronMatches(cron, now)) {
        await enqueue(
          agent.name,
          { trigger: "cron" },
          { singletonKey: `${agent.name}:${stamp}` }
        ).catch((e) => {
          enqueueFailed = true;
          console.error(`[scheduler] enqueue ${agent.name} failed:`, e?.message);
        });
      }
    }
    if (enqueueFailed) failed("enqueue");
  }

  function failed(kind: NonNullable<typeof lastFailure>, error?: unknown) {
    lastFailure = kind;
    lastFailureAt = new Date().toISOString();
    failedTicks++;
    if (error) console.error(`[scheduler] ${kind} failed:`, error);
  }

  function runTick() {
    void tick().catch((error) => failed("tick", error));
  }

  // Align to the top of the next minute, then run every 60s.
  const msToNextMinute = 60_000 - (Date.now() % 60_000);
  const startTimer = setTimeout(() => {
    runTick();
    timer = setInterval(runTick, 60_000);
  }, msToNextMinute);

  return () => {
    clearTimeout(startTimer);
    if (timer) clearInterval(timer);
  };
}
