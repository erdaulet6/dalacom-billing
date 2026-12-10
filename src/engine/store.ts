/** TMF resource documents keyed by (api, coll, scope, id), stored in the same SQLite database as the ledger. */
import { db } from "../db.ts";

let seq = Number((db.prepare("SELECT COALESCE(MAX(seq),0) AS m FROM res").get() as any).m);

const stmts = {
  get: db.prepare("SELECT body FROM res WHERE api=? AND coll=? AND scope=? AND id=?"),
  list: db.prepare("SELECT body FROM res WHERE api=? AND coll=? AND scope=? ORDER BY seq"),
  // uses the index res_billing_account (migration 012): the expression must stay exactly the same
  byAccount: db.prepare("SELECT body FROM res INDEXED BY res_billing_account WHERE api=? AND coll=? AND scope=? AND json_extract(body, '$.billingAccount.id')=? ORDER BY seq"),
  ins: db.prepare("INSERT INTO res (api,coll,scope,id,body,created,updated,seq) VALUES (?,?,?,?,?,?,?,?)"),
  upd: db.prepare("UPDATE res SET body=?, updated=? WHERE api=? AND coll=? AND scope=? AND id=?"),
  del: db.prepare("DELETE FROM res WHERE api=? AND coll=? AND scope=? AND id=?"),
};

export const store = {
  get(api: string, coll: string, scope: string, id: string): any | undefined {
    const r = stmts.get.get(api, coll, scope, String(id)) as any;
    return r ? JSON.parse(r.body) : undefined;
  },
  list(api: string, coll: string, scope = ""): any[] {
    return (stmts.list.all(api, coll, scope) as any[]).map((r) => JSON.parse(r.body));
  },
  /** the documents of one billing account (billingAccount.id), through the index */
  listByAccount(api: string, coll: string, accountId: string, scope = ""): any[] {
    return (stmts.byAccount.all(api, coll, scope, String(accountId)) as any[]).map((r) => JSON.parse(r.body));
  },
  insert(api: string, coll: string, scope: string, id: string, body: any) {
    const now = new Date().toISOString();
    if (seq === 0) seq = Number((db.prepare("SELECT COALESCE(MAX(seq),0) AS m FROM res").get() as any).m);
    stmts.ins.run(api, coll, scope, String(id), JSON.stringify(body), now, now, ++seq);
  },
  update(api: string, coll: string, scope: string, id: string, body: any) {
    stmts.upd.run(JSON.stringify(body), new Date().toISOString(), api, coll, scope, String(id));
  },
  delete(api: string, coll: string, scope: string, id: string) {
    return Number(stmts.del.run(api, coll, scope, String(id)).changes) > 0;
  },
  resetSeq() { seq = 0; },
};
