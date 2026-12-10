-- 006: everything about people, places, installation and installer pay moves to TM Forum resources (stored as TMF documents):
--   people      → TMF632 Individual / Organization, roles → TMF629 Customer, TMF669 PartyRole (Installer)
--   addresses   → TMF673 GeographicAddress, feasibility → TMF645 CheckServiceQualification
--   visit       → TMF646 Appointment, installation → TMF697 WorkOrder
--   installer pay → TMF736 algorithm, TMF738 revenue sharing model, TMF737 revenue sharing report
-- The ledger keeps only the link "billing account → TMF629 Customer" (no personal data in ledger tables).

CREATE TABLE customer_new (
  id TEXT PRIMARY KEY,                              -- TMF629 Customer.id (CUST-0001)
  party_id TEXT,                                    -- TMF632 Individual/Organization id (Customer.engagedParty)
  party_type TEXT CHECK (party_type IN ('Individual','Organization')),
  created TEXT NOT NULL
);
INSERT INTO customer_new (id, party_id, party_type, created)
  SELECT id, NULL, CASE kind WHEN 'organization' THEN 'Organization' ELSE 'Individual' END, created FROM customer;
DROP TABLE customer;
ALTER TABLE customer_new RENAME TO customer;
CREATE INDEX customer_party ON customer(party_id);

DROP TABLE IF EXISTS installer_payout;
DROP TABLE IF EXISTS installer_reward;
DROP TABLE IF EXISTS reward_rate;
DROP TABLE IF EXISTS installer;
