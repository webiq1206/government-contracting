import { afterEach, expect, it, vi } from "vitest";
import { createPulse } from "@/lib/workspace-pulse";
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
function environment() {
  vi.useFakeTimers();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("document", doc);
  const fetch = vi.fn(async () => Response.json({ fingerprint: "same" }));
  vi.stubGlobal("fetch", fetch);
  return { fetch, visibility: (state: string) => {
    doc.visibilityState = state;
    doc.dispatchEvent(new Event("visibilitychange"));
  }};
}
it("shares guide and dashboard reads, suspends in background and stops after unmount",async()=>{
  const {fetch,visibility}=environment();
  const subscribe=createPulse(), a=vi.fn(), b=vi.fn();
  const offA=subscribe(a),offB=subscribe(b);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(fetch).toHaveBeenCalledTimes(11);
  expect(a).toHaveBeenCalledTimes(11);
  expect(b).toHaveBeenCalledTimes(11);
  visibility("hidden");
  await vi.advanceTimersByTimeAsync(600_000);
  expect(fetch).toHaveBeenCalledTimes(11);
  offA(); visibility("visible");
  await vi.advanceTimersByTimeAsync(0);
  expect(b).toHaveBeenLastCalledWith("same",true);
  expect(a).toHaveBeenCalledTimes(11);
  offB();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(fetch).toHaveBeenCalledTimes(12);
  expect(vi.getTimerCount()).toBe(0);
});
it("shows a failure and backs off, then recovers on a successful sample",async()=>{
  const {fetch}=environment();
  fetch.mockRejectedValueOnce(new Error("offline"));
  const receive=vi.fn(), off=createPulse()(receive);
  await vi.advanceTimersByTimeAsync(119_999);
  expect(receive).toHaveBeenCalledWith(null,false);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(receive).toHaveBeenLastCalledWith("same",false);
  off();
});
