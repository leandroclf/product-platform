# Tarefas

- [x] Migrations `008_invoices.sql` e `013_invoice_recovery.sql`.
- [x] `applyInvoiceEvent`, `listInvoices` e pedido de emissão retomável.
- [x] Adapter `StripeInvoices`: normalização, emissão em passos e consulta.
- [x] `reconcileInvoices` para faturas sem notícia e `rejectInvoiceRequest` para pedido recusado ou sem desfecho.
- [x] Exposição no exemplo e smoke.
- [ ] BLOCKED: cálculo tributário e documento fiscal (cobertura e registro não confirmados).
