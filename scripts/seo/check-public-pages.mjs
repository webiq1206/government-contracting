// Run against a local production build with APP_URL set to the canonical origin.
import { chromium } from "playwright";
import { existsSync } from "node:fs";
import assert from "node:assert/strict";

const base = new URL(process.argv[2] || "http://127.0.0.1:3000").origin;
const origin = new URL(process.env.APP_URL || "https://brostco.com").origin;
const xml = await (await fetch(base + "/sitemap.xml")).text();
const urls = Array.from(xml.matchAll(/<loc>([^<]+)<\/loc>/g), match => new URL(match[1]));
assert(urls.length && urls.length === new Set(urls.map(url => url.href)).size);
const browser = await chromium.launch({
  executablePath: existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined,
});
const errors = [];
try {
  for (const width of [390, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.route("**/*", route => new URL(route.request().url()).origin === base
      && route.request().resourceType() !== "media" ? route.continue() : route.abort());
    const titles = new Set(), descriptions = new Set();
    for (const url of urls) {
      try {
        assert.equal(url.origin, origin);
        const response = await page.goto(base + url.pathname, { waitUntil: "load" });
        assert.equal(response.status(), 200);
        assert.equal(page.url(), base + url.pathname);
        const result = await page.evaluate(() => {
          const nodes = Array.from(document.querySelectorAll('script[type="application/ld+json"]'))
            .flatMap(script => { const data = JSON.parse(script.textContent); return data["@graph"] || [data]; });
          return {
            title: document.title,
            description: document.querySelector('meta[name="description"]')?.content,
            canonicals: Array.from(document.querySelectorAll('link[rel="canonical"]'), el => el.href),
            robots: document.querySelector('meta[name="robots"]')?.content || "",
            headings: Array.from(document.querySelectorAll("h1"), el => el.innerText.trim()),
            overflow: document.documentElement.scrollWidth - innerWidth,
            nodes,
          };
        });
        assert.deepEqual(result.canonicals, [url.href]);
        assert.doesNotMatch(result.robots + (response.headers()["x-robots-tag"] || ""), /noindex|nosnippet|none/i);
        assert(result.title && !titles.has(result.title), "Missing or duplicate title");
        assert(result.description && !descriptions.has(result.description), "Missing or duplicate description");
        titles.add(result.title);
        descriptions.add(result.description);
        assert(result.headings.length === 1 && result.headings[0], "Expected one heading");
        const node = result.nodes.find(item => item["@id"] === url.href + "#webpage");
        assert(node && new URL(node.url).href === url.href, "Missing matching page entity");
        if (node.mainEntity) assert(result.nodes.some(item => item["@id"] === node.mainEntity["@id"]), "Missing main entity");
        assert(result.overflow <= 1, "Horizontal overflow " + result.overflow);
        console.log(width, url.pathname, "OK");
      } catch (error) {
        errors.push([width, url.pathname, error.message]);
      }
    }
    await page.close();
  }
} finally {
  await browser.close();
}
if (errors.length) {
  console.error(errors);
  process.exitCode = 1;
}
