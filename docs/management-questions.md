# InnoIT management questions

The suite uses the last completed calendar month in Europe/Madrid. The live
baseline on 12 December 2026 tested November 2026 against the currently hosted
service. It confirmed eight answers in 12 MCP tool calls. Five targeted calls
confirmed three more answers using an agency from an invoice, a responsible
manager from an action, and a paid November invoice. The cumulative live
result is 11 verified, 7 blocked and 2 incomplete. A tool call may make
several provider requests.

| # | Role | Question | Required evidence | Live baseline |
|---|---|---|---|---|
| 1 | CFO | How much did we invoice excluding tax last month? | Boond Global Synthesis turnover for the invoice issue dates | Verified |
| 2 | CFO | What was gross contributive invoiced margin last month? | Boond Global Synthesis margin for the same dates | Verified |
| 3 | CFO | How did invoiced turnover change from the previous month? | Two comparable periods from the same reporting source | Verified |
| 4 | CFO | How much turnover and margin came from a selected agency? | Numeric indicators linked to the requested agency ID | Verified on a sample agency linked to an invoice |
| 5 | CFO | How many invoices and credit notes did we issue last month? | Verified issue-date range and provider total | Verified |
| 6 | CFO | Can we inspect a credit note and its invoiced amount? | Explicit credit-note flag, amount and currency reference | Verified |
| 7 | CFO | What are the reported cash balances and dates by bank account? | Explicit balance, currency and as-of date for every visible account | Provider denied banking access |
| 8 | CFO | What is left to reconcile on the latest transaction for a selected account? | Account-linked transaction with a reconciliation amount and currency | Needs access and an account ID |
| 9 | CFO | Can we confirm the amount, customer and payment dates on a selected invoice? | Invoice identity, currency, customer, due date and recorded payment date | Verified on a paid November invoice |
| 10 | Manager | Which sampled opportunity has enough information for pipeline review? | Status, value and currency reference | Hosted response lacks verifiable pipeline fields |
| 11 | Manager | How many actions started across the visible perimeter last month? | Verified provider total for the reporting window | Verified |
| 12 | Manager | How many actions started for a specific responsible manager? | Provider count filtered by verified resource ID | Verified for a manager linked to a November action |
| 13 | Manager | Who is assigned to the Madrid office? | Authoritative office assignment and a complete scoped roster | Hosted roster unavailable; the new route requires a confirmed Madrid agency ID |
| 14 | CFO | What monthly contract salary is on record for a specific resource? | Resource-linked contract with date and reported monthly amount | Needs restricted key and verified resource ID |
| 15 | Manager | What leave balance does Boond report for an authorized team member? | Account period, and balances after used leave and after requests | New route needs deployment, restricted key and verified resource ID |
| 16 | Manager | What is the status of a visible delivery project? | Project ID and provider status | Verified |
| 17 | Manager | How much regular time was recorded on a sampled timesheet last month? | Month and regular-day units from the provider | Hosted response lacks verifiable units |
| 18 | CTO | How many upstream requests have we used and how many remain this month? | Durable monthly ledger and process counters | Usage tool and ledger are pending rollout |
| 19 | CTO | Which authenticated Boond identity serves the connector? | Current-user identifier and identity label | Verified |
| 20 | CTO | Can we resolve known documents in one request and identify missing IDs? | Every requested ID accounted for, with at least one resolved record | Needs the viewer tool, app access and known IDs |

A missing payment date does not establish an overdue amount. This suite does
not add account balances across currencies or substitute invoiced turnover for
cash. Madrid keyword or proximity hits do not establish an office assignment.
For question 13, supply the known Madrid office agency ID. The tool verifies
each row’s agency relationship and reports the visible roster only.
Boond documents regular timesheet duration in days. Contract compensation is
reported in its source monthly unit. [Boond API](https://doc.boondmanager.com/api-externe/)
· [Regular time units](https://doc.boondmanager.com/bddboondmanager/classes/TAB_TEMPS.html#property_TEMPS_DUREE)

## Run the checks

Set `BOOND_MCP_API_KEY` privately, then run:

```sh
npm run test:responses:hosted -- --management
npm run test:responses:hosted -- --management --questions=1,2,7,18
```

The report contains check statuses, not record contents or credentials.
Reused calls share one response. The default ceiling is 14 MCP tool calls,
adjustable with `BOOND_MCP_MAX_TOOL_CALLS`. A separately configured upstream
budget is required to cap the actual provider requests.

For targeted tests, supply the relevant verified ID in
`BOOND_MCP_AGENCY_ID`, `BOOND_MCP_MADRID_AGENCY_ID`, `BOOND_MCP_BANK_ACCOUNT_ID`,
`BOOND_MCP_INVOICE_ID`, `BOOND_MCP_MANAGER_ID`,
`BOOND_MCP_LEAVE_RESOURCE_ID`, or comma-separated `BOOND_MCP_DOCUMENT_IDS`.
Run questions 14 and 15 separately with the restricted HR credential and
the respective resource IDs. Keep this credential separate from the regular
agent key.
