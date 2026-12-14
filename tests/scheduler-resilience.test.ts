import { it } from "vitest";
import assert from "node:assert/strict";
import { waitForDatabase, schedulerPaused } from "../lib/boot-step";

const silent = { log: () => {}, sleep: async () => {} };

it("recovers after the former twelve-probe cutoff with bounded delay", async () => {
  let attempts = 0;
  const delays: number[] = [];
  await waitForDatabase(async () => ++attempts === 16, {
    ...silent, sleep: async ms => { delays.push(ms); },
  });
  assert.equal(attempts, 16);
  assert.equal(delays.length, 15);
  assert.equal(Math.max(...delays), 60_000);
});

it("honors a pause after a transient failure", async () => {
  let attempts = 0;
  assert.equal(await schedulerPaused(async () => {
    if (++attempts === 1) throw new Error("offline");
    return { paused: true };
  }, silent), true);
  assert.equal(attempts, 2);
});

it("fails closed after three failed reads", async () => {
  let attempts = 0;
  await assert.rejects(schedulerPaused(async () => {
    attempts++;
    throw new Error("offline");
  }, silent), /offline/);
  assert.equal(attempts, 3);
});

it("rejects a late switch reading and accepts a fresh one", async () => {
  let now = 59_999;
  await assert.rejects(schedulerPaused(async () => {
    now++;
    return { paused: false };
  }, silent, () => now), /minute expired/);
  assert.equal(await schedulerPaused(async () => ({ paused: false }), silent, () => now), false);
});
