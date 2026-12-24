# product-platform-harness

Reusable runtime capabilities for products in the portfolio.

## Modules

- `core`: plans, entitlements and usage policy.
- `growth`: product events, sales signals and CRM/analytics boundaries.
- `commerce`: provider-neutral payments, subscriptions and webhook contracts.
- `economics`: payment economics and FinOps ledger primitives.
- `observability`: privacy-safe common telemetry attributes.

Products keep domain logic and product-specific adapters/configuration. Shared behavior is implemented here once, released immutably, and consumed by products. Contracts and portfolio ownership remain in `product-platform-kit`.

## Selling with the harness

The unreleased 0.3.0 candidate adds hosted checkout, invoices, API keys, audit, rate limiting, tenant export, reconciliation and
retention. Start with [docs/COMMERCE.md](docs/COMMERCE.md); see [CHANGELOG.md](CHANGELOG.md) for known limits.

## Initial adoption

Latest verified release (2026-10-14): `harness-v0.2.1`, published with the TypeScript tarball,
Python wheel and `SHA256SUMS`. The stricter
event validator rejects previously accepted unknown fields; validate adapters
before upgrading from the `0.1.0` pilot artifact.

`vehicle-tracking` consumes the `harness-v0.2.0` tarball from commit
`b3375495bd86b6ee01d8430419496cbc492fbb49`; `bussola-financeira` consumes the
`harness-v0.2.1` wheel from `4040e76bbd0ff8b5933550121b07201010919bf5`.
Their `vendor/harness-artifact.json` files record the version and checksum.
Local changes require a new immutable release before consumer adoption. The published artifact does not implement
durable usage metering, webhook inbox or outbox delivery; unreleased candidates in this checkout are described in
[docs/DURABLE-RUNTIME.md](docs/DURABLE-RUNTIME.md) and exercised by [examples/minimal-product](examples/minimal-product/README.md).

Python ProductEvent runtime is now maintained in `packages/python`, using the
`product_platform_harness` import. Previous kit packages remain frozen compatibility
snapshots until consumers migrate. `npm run validate` runs build, TypeScript tests
and Python standard-library tests against the canonical kit corpus
(`../kit/contracts/product-event/fixtures/compatibility-cases.json`); there is no local copy.
`PRODUCT_EVENT_CASES` overrides the path. Runtime validators reject unknown fields and invalid
metadata; typed callers alone do not provide this boundary.

CI-01 KPI calculations exist in this checkout as `calculate_kpi(input, evidence)` from
`product_platform_harness` (Python) and `calculateKpi(input, evidence)` from the package root
`@leandroclf/product-platform-harness` (TypeScript; `exports` has no `/observability` subpath).
Both return `windowStart`, `windowEnd`, `source`, `coverage`, `kind`, `value`, `reason` and,
for monetary KPIs, `currency`; malformed input raises (`Error` / `ValueError`). Semantics,
formulas and the partial real-baseline status live in the kit
(`../kit/docs/PRODUCT-KPI-CATALOG.md`).

The functions only calculate. The consumer owns source verification, product/environment
selection, the `[windowStart, windowEnd)` window, cohort deduplication, reconciliation and the
declared coverage. Missing data (`missing_data`), empty denominators (`empty_denominator`) and
observed zero remain distinct; partial coverage is preserved. `npm run validate` checks both
implementations against the synthetic `fixtures/kpi-cases.json`; those fixtures are not
operational measurements. Availability in the published `harness-v0.2.1` artifact is not
claimed for either runtime; consumers need a later immutable release before adopting them.
