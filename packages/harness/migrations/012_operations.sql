-- EXPAND only. Supports provider reconciliation and retention.
ALTER TABLE product_payment_state_v1 ADD COLUMN next_check_at timestamptz;
CREATE INDEX product_payment_state_live_subscription_v1
  ON product_payment_state_v1 (product_id, gateway, provider_account_id, environment, last_occurred_at)
  WHERE resource_type = 'subscription' AND status <> 'canceled';
CREATE INDEX product_payment_inbox_processed_v1
  ON product_payment_inbox_v1 (product_id, gateway, provider_account_id, environment, processed_at) WHERE state = 'processed';
CREATE INDEX product_payment_inbox_dead_v1
  ON product_payment_inbox_v1 (product_id, gateway, provider_account_id, environment) WHERE state = 'dead_letter';
CREATE INDEX product_payment_inbox_replay_event_v1
  ON product_payment_inbox_replay_v1 (product_id, gateway, provider_account_id, environment, external_event_id);
CREATE INDEX product_outbox_delivered_v1
  ON product_outbox_v1 (product_id, environment, delivered_at) WHERE state = 'delivered';
CREATE INDEX product_outbox_dead_v1
  ON product_outbox_v1 (product_id, environment) WHERE state = 'dead_letter';
CREATE INDEX product_outbox_replay_message_v1
  ON product_outbox_replay_v1 (product_id, environment, message_id);
