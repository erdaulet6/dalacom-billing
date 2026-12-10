-- 012: speed — TMF documents found by their billing account (TMF637 Product, TMF622 ProductOrder … billingAccount.id).
-- Without it every "products of this account" read parsed every product of every subscriber: a billing run over N accounts
-- cost N² document reads (2 000 accounts ≈ 1 min). The index keeps it per account; the documents themselves do not change.
CREATE INDEX res_billing_account ON res(api, coll, scope, json_extract(body, '$.billingAccount.id'));
