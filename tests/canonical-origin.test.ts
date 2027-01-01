import { afterEach, describe, expect, it } from "vitest";
import { siteUrl } from "@/lib/marketing/schema";

const original = process.env.APP_URL;

afterEach(() => {
  if (original === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = original;
});

describe("canonical public origin", () => {
  it("defaults to the apex BrostCo host", () => {
    delete process.env.APP_URL;
    expect(siteUrl()).toBe("https://brostco.com");
  });

  it("rewrites www and http BrostCo hosts to https://brostco.com", () => {
    process.env.APP_URL = "https://www.brostco.com/";
    expect(siteUrl()).toBe("https://brostco.com");
    process.env.APP_URL = "http://brostco.com";
    expect(siteUrl()).toBe("https://brostco.com");
  });

  it("leaves local and preview hosts unchanged", () => {
    process.env.APP_URL = "http://localhost:3000";
    expect(siteUrl()).toBe("http://localhost:3000");
    process.env.APP_URL = "https://example.test";
    expect(siteUrl()).toBe("https://example.test");
  });
});
