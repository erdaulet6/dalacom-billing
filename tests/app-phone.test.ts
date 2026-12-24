/** 23.12.2026: the phone field of the app — spaces by itself, no extra digits (PhoneInput, web/app/phone.ts) */
import assert from "node:assert/strict";
import { test } from "node:test";
import { typedPhone } from "../web/app/phone.ts";

/** a number typed key by key after the «+7 » already in the field */
const typed = (keys: string, from = "+7 ") => [...keys].reduce((v, k) => typedPhone(v + k, v), from);

test("номер с клавиатуры: пробелы сами, лишняя цифра не вводится", () => {
  assert.equal(typed("7010000000"), "+7 701 000 00 00");
  assert.equal(typed("70100000000"), "+7 701 000 00 00");
  assert.equal(typed("87010000000"), "+7 701 000 00 00");
  assert.equal(typed("+77010000000", ""), "+7 701 000 00 00");
});
test("вставка номера в любом виде", () => {
  for (const p of ["+7 701 000 00 01", "87010000001", "77010000001", "7010000001", "8 (701) 000-00-01"]) {
    assert.equal(typedPhone(p, ""), "+7 701 000 00 01", `вместо поля: ${p}`);
    assert.equal(typedPhone(`+7 ${p}`, "+7 "), "+7 701 000 00 01", `после «+7 »: ${p}`);
  }
});
test("стирание: до «+7 » и не дальше", () => {
  let v = "+7 701 000 00 00";
  for (let i = 0; i < 20; i++) v = typedPhone(v.slice(0, -1), v);
  assert.equal(v, "+7 ");
});
