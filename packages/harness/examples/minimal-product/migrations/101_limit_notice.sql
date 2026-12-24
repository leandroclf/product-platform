-- One limit_reached event per tenant, capability and period.
CREATE TABLE app_limit_notice (
  tenant_id text NOT NULL REFERENCES app_tenant,
  capability text NOT NULL,
  period text NOT NULL,
  PRIMARY KEY (tenant_id, capability, period)
);
