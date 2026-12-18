import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import nextConfig from "../next.config.mjs";
import loadCustomRoutesModule from "next/dist/lib/load-custom-routes.js";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match.js";
import { getRedirectStatus, modifyRouteRegex } from "next/dist/lib/redirect-status.js";
import { prepareDestination } from "next/dist/shared/lib/router/utils/prepare-destination.js";
import { middleware } from "../middleware";

/**
 * /pricing 404s in production. The live page is /pricing-guide. The redirect
 * is a next.config rule (permanent: true, which Next serves as 308) so it
 * runs before middleware and before any page render.
 *
 * The assertions below use Next's own route compiler, the same one that
 * builds the redirect table at startup, including the built-in trailing-slash
 * rule that runs ahead of ours.
 */

type RedirectRule = {
  source: string;
  destination: string;
  permanent?: boolean;
  statusCode?: number;
  internal?: boolean;
};

const loadCustomRoutes =
  typeof loadCustomRoutesModule === "function"
    ? loadCustomRoutesModule
    : loadCustomRoutesModule.default;

function compile(item: RedirectRule) {
  const match = getPathMatch(item.source, {
    strict: true,
    removeUnnamedParams: true,
    regexModifier: (regex: string) =>
      item.internal ? regex : modifyRouteRegex(regex, ["/_next"]),
    sensitive: false,
  });
  return { ...item, match };
}

async function redirectTable() {
  const { redirects } = await loadCustomRoutes({ ...nextConfig });
  return (redirects as RedirectRule[]).map(compile);
}

function resolve(
  routes: Awaited<ReturnType<typeof redirectTable>>,
  pathname: string,
  query: Record<string, string> = {},
) {
  for (const route of routes) {
    const params = route.match(pathname);
    if (!params) continue;
    const { parsedDestination } = prepareDestination({
      appendParamsToQuery: false,
      destination: route.destination,
      params,
      query,
    });
    return {
      status: getRedirectStatus(route),
      pathname: parsedDestination.pathname as string,
      query: parsedDestination.query as Record<string, string>,
      internal: Boolean(route.internal),
    };
  }
  return null;
}

describe("/pricing redirect", () => {
  it("is a single permanent redirect to /pricing-guide", async () => {
    expect(await nextConfig.redirects()).toEqual([
      {
        source: "/pricing",
        destination: "/pricing-guide",
        permanent: true,
      },
    ]);
    const routes = await redirectTable();
    expect(resolve(routes, "/pricing")).toEqual({
      status: 308,
      pathname: "/pricing-guide",
      query: {},
      internal: false,
    });
    expect(resolve(routes, "/pricing", { plan: "annual" })).toMatchObject({
      status: 308,
      pathname: "/pricing-guide",
      query: { plan: "annual" },
      internal: false,
    });
  });

  it("follows Next's trailing-slash redirect into the same guide", async () => {
    const routes = await redirectTable();
    const slash = resolve(routes, "/pricing/");
    expect(slash).toMatchObject({ status: 308, pathname: "/pricing", internal: true });
    expect(resolve(routes, slash!.pathname)).toEqual({
      status: 308,
      pathname: "/pricing-guide",
      query: {},
      internal: false,
    });
  });

  it("leaves the guide, the pricing API, and other pages alone", async () => {
    const routes = await redirectTable();
    for (const path of [
      "/pricing-guide",
      "/api/opportunities/abc/pricing",
      "/platform",
      "/pricing/extra",
    ]) {
      const hit = resolve(routes, path);
      expect(hit?.pathname ?? null, path).not.toBe("/pricing-guide");
      if (hit) expect(hit.internal, path).toBe(true);
    }
    expect(resolve(routes, "/pricing-guide")).toBeNull();
  });

  it("does not let middleware turn pricing into a login redirect", () => {
    for (const path of ["/pricing", "/pricing/", "/pricing-guide"]) {
      const response = middleware(new NextRequest(`https://brostco.com${path}`));
      expect(response.headers.get("location"), path).toBeNull();
      expect(response.headers.get("x-middleware-next"), path).toBe("1");
    }
  });
});
