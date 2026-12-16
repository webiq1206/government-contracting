import { NextResponse } from "next/server";
import { query } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Email click tracking: records the click, then redirects to the real URL. */
export async function GET(req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const url = new URL(req.url);
  const target = url.searchParams.get("u");
  await query(
    `update communications
        set clicked_at = coalesce(clicked_at, now())
      where tracking_id = $1 and clicked_at is null
        and direction = 'outbound' and channel = 'email'`,
    [params.id]
  ).catch(() => console.warn("[tracking] Could not record click signal"));

  // Only redirect to well-formed absolute http(s) URLs (open-redirect guard).
  if (target && /^https?:\/\//i.test(target)) {
    try {
      return NextResponse.redirect(new URL(target).toString(), 302);
    } catch {
      /* fall through */
    }
  }
  return NextResponse.json({ ok: true });
}
