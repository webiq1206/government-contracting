import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import Admin from "@/app/(dash)/admin/page";
import Settings from "@/app/(dash)/settings/page";
import Automation from "@/app/(dash)/automation/page";
import Opportunities from "@/app/(dash)/opportunities/page";
import EmailLog from "@/app/(dash)/email-log/page";

const { requirePlatformAdmin } = vi.hoisted(() => ({
  requirePlatformAdmin: vi.fn(),
}));
vi.mock("@/lib/platform-admin", () => ({ requirePlatformAdmin }));

// Fixed destinations produce immediate redirects in streamed HTML. Check
// the actual Next redirect signal as well as preserved bookmark parameters.
function destination(url: string) {
  return expect.objectContaining({ digest: `NEXT_REDIRECT;replace;${url};308;` });
}

describe("accessible bookmarks", () => {
  it("keeps admin routing behind a role check", async () => {
    requirePlatformAdmin.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(Admin()).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
    requirePlatformAdmin.mockResolvedValueOnce({ id: "fixture" });
    await expect(Admin()).rejects.toEqual(destination("/admin/accounts"));
    expect(requirePlatformAdmin).toHaveBeenCalledTimes(2);
  });

  it("opens profile and agent settings immediately", async () => {
    await expect(Promise.resolve().then(Settings)).rejects.toEqual(destination("/settings/profile"));
    await expect(Promise.resolve().then(Automation)).rejects.toEqual(destination("/agents"));
  });

  it("preserves closed opportunities and repeated filters", async () => {
    const searchParams = Promise.resolve({ status: "archived", q: ["office", "new work"] });
    await expect(Opportunities({ searchParams })).rejects.toEqual(
      destination("/pipeline?closed=1&q=office&q=new+work"),
    );
  });

  it("maps legacy delivery filters and safely encodes text", async () => {
    const searchParams = Promise.resolve({ q: "A & B", status: "deferred" });
    await expect(EmailLog({ searchParams })).rejects.toEqual(
      destination("/communications?q=A+%26+B&filter=delivery_failed"),
    );
  });

  it("keeps an underline on the invitation sign-in link without hover", () => {
    const page = readFileSync("app/invite/page.tsx", "utf8");
    expect(page).toMatch(/href="\/login"\s+className="[^"]*\sunderline(?:\s|")/);
  });
});
