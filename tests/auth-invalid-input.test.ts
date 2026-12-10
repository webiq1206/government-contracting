import { expect, it, vi } from "vitest";
import { POST as login } from "../app/api/auth/login/route";
import { POST as signup } from "../app/api/auth/signup/route";

vi.mock("../lib/auth-signup", () => ({ signupAccount: vi.fn(() => { throw Error("unexpected signup"); }) }));
vi.mock("../lib/auth", () => ({ authenticate: vi.fn(() => { throw Error("unexpected login"); }) }));

it.each([null, { email: [], password: "test" }, { email: "user@example.test", password: {} }])(
  "rejects malformed account credentials before starting a session %#", async body => {
    for (const handler of [login, signup]) {
      const response = await handler(new Request("https://example.test/", {
        method: "POST", body: JSON.stringify(body),
      }));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: expect.any(String) });
    }
  });
