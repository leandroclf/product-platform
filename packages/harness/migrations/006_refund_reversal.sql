-- EXPAND only. Requires 002_financial_records.sql and 004_outbox.sql. Accepts everything the previous checks accepted.
ALTER TABLE product_ledger_entry_v1
  DROP CONSTRAINT product_ledger_entry_v1_kind_check,
  DROP CONSTRAINT product_ledger_entry_v1_check,
  ADD CONSTRAINT product_ledger_entry_v1_kind_check
    CHECK (kind IN ('payment', 'refund', 'refund_reversal', 'dispute', 'dispute_reversal')),
  ADD CONSTRAINT product_ledger_entry_v1_check
    CHECK (CASE WHEN kind IN ('refund', 'dispute') THEN amount_minor < 0 ELSE amount_minor >= 0 END);

-- Only normalized statuses: a raw provider status would silently deny access.
ALTER TABLE product_payment_state_v1 ADD CONSTRAINT product_payment_state_v1_status_check CHECK (
  (resource_type = 'payment' AND status IN ('pending', 'authorized', 'paid', 'failed', 'refunded', 'canceled'))
  OR (resource_type = 'subscription' AND status IN ('pending', 'active', 'past_due', 'paused', 'canceled', 'failed')));

CREATE INDEX product_outbox_dead_letter_v1 ON product_outbox_v1 (product_id, environment) WHERE state = 'dead_letter';
