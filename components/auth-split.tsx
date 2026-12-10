/* eslint-disable @next/next/no-img-element */
import type { ReactNode } from "react";
import Link from "next/link";
import { ThemeToggle } from "@/components/theme-toggle";

/**
 * Split workspace entrance used by login and signup.
 *
 * The wide panel reuses the illustrative infrastructure still from the
 * BrostCo homepage film. The source is recorded in hero-manifest.json.
 */
export function AuthSplit({
  kicker,
  headline,
  support,
  footer,
  children,
}: {
  kicker: string;
  headline: ReactNode;
  support: string;
  footer: string;
  children: ReactNode;
}) {
  return (
    <div className="auth-split">
      <aside className="auth-hero" aria-label="BrostCo">
        <div className="auth-hero-media" aria-hidden="true">
          <picture>
            <source
              media="(max-width: 1023px)"
              srcSet="/brand/wordmark-light.png"
            />
            <img
              src="/marketing/hero-poster-full.jpg"
              alt=""
              width={1280}
              height={720}
              className="auth-hero-photo"
              decoding="async"
              fetchPriority="high"
            />
          </picture>
          <div className="auth-hero-scrim" />
        </div>
        <div className="auth-hero-copy">
          <Link href="/" className="auth-brand">
            {/* White wordmark, always, because this panel stays photographic. */}
            <img
              src="/brand/wordmark-light.png"
              alt="BrostCo"
              width={699}
              height={160}
              className="auth-brand-mark"
              draggable={false}
            />
          </Link>
          <div className="auth-hero-story">
            <p className="auth-hero-kicker">{kicker}</p>
            <p className="auth-hero-title">{headline}</p>
            <p className="auth-hero-support">{support}</p>
            <p className="auth-hero-foot">{footer}</p>
          </div>
        </div>
      </aside>
      <main className="auth-panel">
        <div className="auth-panel-bar">
          <Link href="/" className="auth-back">
            Back to BrostCo
          </Link>
          <ThemeToggle compact />
        </div>
        <div className="auth-panel-body">
          {children}
          <div data-analytics-slot />
        </div>
      </main>
    </div>
  );
}
