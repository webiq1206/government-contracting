import { beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { GET as trackClick } from "../app/api/track/click/[id]/route";
import { GET as trackOpen } from "../app/api/track/open/[id]/route";
import { MESSAGE_STATE_LABEL, messageState } from "../lib/domain/message-state";
const db = vi.hoisted(() => ({query: vi.fn()}));
vi.mock("../lib/db", () => db);

describe("Tracking activity and transport evidence", () => {
  beforeEach(() => { db.query.mockReset(); });
  it("records the first signal once without promoting or rewriting a send", async () => {
    const pg = new PGlite();
    try {
      await pg.exec(`create table communications(tracking_id text, delivery_state text, direction text default 'outbound',
        channel text default 'email', opened_at timestamptz, clicked_at timestamptz);
        insert into communications(tracking_id,delivery_state) values ('a','sent'),('b','bounced'),('c','deferred');
        insert into communications(tracking_id,delivery_state,direction) values ('a','sent','inbound');`);
      const writes: number[] = [];
      db.query.mockImplementation(async (sql, params) => {
        const result = await pg.query(sql,params);
        writes.push(result.affectedRows ?? 0);
        return result.rows;
      });
      for (const id of ["a","a","b","c"]) {
        const params = Promise.resolve({id});
        expect((await trackOpen(new Request("https://example.test/open"),{params})).headers.get("content-type")).toBe("image/gif");
        expect((await trackClick(new Request("https://example.test/click?u=https://example.test/path"),{params})).status).toBe(302);
      }
      expect(writes).toEqual([1,1,0,0,1,1,1,1]);
      expect((await pg.query("select delivery_state from communications where direction='outbound' order by tracking_id")).rows)
        .toEqual(["sent","bounced","deferred"].map(delivery_state=>({delivery_state})));
    } finally { await pg.close(); }
  }, 30000);
  it("keeps old labels unverified and never treats unrecognized states as sends", () => {
    const row = {direction:"outbound",subject:null,provider:"gmail",delivery_detail:null,opened_at:null,clicked_at:null,replied_at:null};
    expect(MESSAGE_STATE_LABEL[messageState({...row, delivery_state:"delivered"})]).toContain("Historical");
    expect(messageState({...row,delivery_state:"unmapped"})).toBe("unknown");
  });
});
