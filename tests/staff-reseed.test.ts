/**
 * A working database seeded before new employees were added (17.12: the catalog approvers product, fin, lawyer, boss-comm)
 * gets them on the next start; existing employees keep their passwords.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { TestServer } from "./helpers.ts";

const s = new TestServer({ ACCESS_CONTROL: "on" });
after(() => s.dispose());

test("сотрудники: недостающие учётки досеваются при запуске, пароли прежних не меняются", async () => {
  await s.start();
  assert.equal((await s.post("/dalacom/v1/auth/login", { login: "boss-comm", password: "demo" })).status, 200, "свежая база: руководитель коммерческого блока есть");
  await s.stop();
  // a database from before the catalog approvers: no boss-comm, no product
  const db = new DatabaseSync(s.db, { enableForeignKeyConstraints: false });
  db.prepare("DELETE FROM credential WHERE login IN ('boss-comm','product')").run();
  const kassir = (db.prepare("SELECT secret_hash FROM credential WHERE login='kassir'").get() as any).secret_hash;
  db.close();
  await s.start();
  for (const login of ["boss-comm", "product"])
    assert.equal((await s.post("/dalacom/v1/auth/login", { login, password: "demo" })).status, 200, `${login} досеян при запуске`);
  await s.stop();
  const db2 = new DatabaseSync(s.db, { readOnly: true });
  assert.equal((db2.prepare("SELECT secret_hash FROM credential WHERE login='kassir'").get() as any).secret_hash, kassir, "пароль кассира не перезаписан");
  db2.close();
});
