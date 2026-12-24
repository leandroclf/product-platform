-- EXPAND only. Apply explicitly with the product's migration system; never at import/startup.
CREATE TABLE product_outbox_v1 (
  product_id text NOT NULL,
  environment text NOT NULL,
  message_id text NOT NULL,
  topic text NOT NULL,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'delivered', 'dead_letter')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_token text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivered_at timestamptz,
  PRIMARY KEY (product_id, environment, message_id),
  CHECK ((state = 'delivered') = (delivered_at IS NOT NULL)),
  CHECK (state = 'pending' OR lease_token IS NULL)
);
CREATE INDEX product_outbox_pending_v1
  ON product_outbox_v1 (product_id, environment, available_at, created_at) WHERE state = 'pending';

CREATE TABLE product_outbox_replay_v1 (
  product_id text NOT NULL,
  environment text NOT NULL,
  replay_id text NOT NULL,
  message_id text NOT NULL,
  actor_id text NOT NULL,
  reason_code text NOT NULL,
  replayed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (product_id, environment, replay_id),
  FOREIGN KEY (product_id, environment, message_id) REFERENCES product_outbox_v1
);
