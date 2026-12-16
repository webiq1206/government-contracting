import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseHTML } from "linkedom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ClarityAnalytics, AnalyticsPreferencesButton } from "@/components/marketing/clarity-analytics";
const mock = vi.hoisted(() => ({ path: "/today", allowed: vi.fn(() => true), consent: vi.fn(), page: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => mock.path }));
vi.mock("@/lib/client/ga4", () => ({ ANALYTICS_CHOICE_KEY: "test-choice", analyticsAllowed: mock.allowed,
  setGa4Consent: mock.consent, syncGa4Page: mock.page }));
let root: Root;
beforeEach(() => {
  const { window } = parseHTML("<html><head></head><body><main></main></body></html>");
  vi.stubGlobal("window", window); vi.stubGlobal("document", window.document);
  vi.stubGlobal("Event", window.Event); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("localStorage", { getItem: () => "denied", setItem: vi.fn() });
  mock.path = "/today";
  mock.allowed.mockReturnValue(true); mock.consent.mockClear(); mock.page.mockClear();
  root = createRoot(document.querySelector("main")!);
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });
it("leaves no fixed overlay after a consent choice", async () => {
  await act(async () => root.render(<ClarityAnalytics />));
  expect(document.querySelector("button")).toBeNull();
  expect(document.querySelector("script")).toBeNull();
});
it("keeps consent reachable from an in-flow control without granting it", async () => {
  await act(async () => root.render(<><AnalyticsPreferencesButton /><ClarityAnalytics /></>));
  const button = document.querySelector("button")!;
  expect(button.textContent).toBe("Analytics preferences");
  expect(button.className).not.toContain("fixed");
  await act(async () => button.dispatchEvent(new window.Event("click", { bubbles: true })));
  expect(document.querySelector('[aria-label="Optional analytics"]')).not.toBeNull();
  expect(document.querySelector("script")).toBeNull();
  const decline = [...document.querySelectorAll("button")].find(node => node.textContent === "Decline")!;
  await act(async () => decline.dispatchEvent(new window.Event("click", { bubbles: true })));
  expect(document.querySelector('[aria-label="Optional analytics"]')).toBeNull();
  expect(localStorage.setItem).toHaveBeenCalledWith("test-choice", "denied");
});
it("does not bypass browser privacy signals", async () => {
  mock.allowed.mockReturnValue(false);
  await act(async () => root.render(<><AnalyticsPreferencesButton /><ClarityAnalytics /></>));
  expect(document.querySelector("button")?.disabled).toBe(true);
  expect(document.querySelector('[aria-label="Optional analytics"]')).toBeNull();
  expect(document.querySelector("script")).toBeNull();
});
it("keeps the initial notice beside the content and away from the primary action", async () => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  await act(async () => root.render(<><div data-analytics-slot /><ClarityAnalytics /></>));
  const slot = document.querySelector('[data-analytics-slot] [aria-label="Optional analytics"]');
  expect(slot).not.toBeNull();
  expect(slot?.className).not.toContain("fixed");
  expect(mock.consent).not.toHaveBeenCalledWith(true);
});

it("requests fresh permission for replay after a prior Google-only choice", async () => {
  mock.path = "/";
  vi.stubGlobal("localStorage", { getItem: (key: string) => key==="test-choice" ? "granted" : null, setItem: vi.fn() });
  await act(async () => root.render(<ClarityAnalytics />));
  expect(document.querySelector("script")).toBeNull();
  const allow = [...document.querySelectorAll("button")].find(b => b.textContent === "Allow analytics")!;
  await act(async () => allow.dispatchEvent(new window.Event("click", { bubbles: true })));
  expect(document.querySelectorAll("script#microsoft-clarity")).toHaveLength(1);
  mock.path = "/today";
  await act(async () => root.render(<ClarityAnalytics />));
  expect(window.clarity?.q).toContainEqual(["stop"]);
});
it.each(["/signup", "/today", "/login", "/contact", "/tools/capability-statement", "/admin/health"])("excludes replay on %s even after consent", async path => {
  mock.path = path;
  vi.stubGlobal("localStorage", { getItem: () => "granted", setItem: vi.fn() });
  await act(async () => root.render(<ClarityAnalytics />));
  expect(document.querySelector("script")).toBeNull();
});
