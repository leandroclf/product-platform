-- EXPAND only. Fixed windows; expired rows are removed by the retention routine.
CREATE TABLE product_rate_window_v1 (
  product_id text NOT NULL,
  environment text NOT NULL,
  bucket text NOT NULL,
  window_start timestamptz NOT NULL,
  hits bigint NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (product_id, environment, bucket, window_start)
);
CREATE INDEX product_rate_window_expiry_v1 ON product_rate_window_v1 (expires_at);
