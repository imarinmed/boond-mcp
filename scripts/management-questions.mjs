const textBlocks = result => result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
const finite = value => typeof value === 'number' && Number.isFinite(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const present = value => typeof value === 'string' && value.trim() !== '' && !/^(?:undefined|null|unknown|unavailable)$/i.test(value.trim());
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value);
const pagination = (value, limit) => count(value?.total) && value.page === 1 && value.limit === limit;
const pass = detail => ({ status: 'PASS', detail });
const blocked = detail => ({ status: 'BLOCKED', detail });
const gap = detail => ({ status: 'GAP', detail });
const error = detail => ({ status: 'FAIL', detail });
const empty = detail => ({ status: 'EMPTY', detail });
const one = { page: 1, limit: 1 };

export function reportingPeriods(now = new Date()) {
  const local = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit',
  }).format(now);
  const [year, month] = local.split('-').map(Number);
  const range = monthsBack => {
    const startDate = new Date(Date.UTC(year, month - 1 - monthsBack, 1)).toISOString().slice(0, 10);
    const endDate = new Date(Date.UTC(year, month - monthsBack, 0)).toISOString().slice(0, 10);
    return { startDate, endDate };
  };
  return { latest: range(1), previous: range(2) };
}

function checkMetric(data, range, field) {
  return data?.basis === 'invoiceDate' && data.startDate === range.startDate &&
    data.endDate === range.endDate && finite(data.overall?.[field]);
}

function sourcedInvoice(data) {
  const row = data?.invoice;
  return present(row?.id) && date(row.issuedAt) && finite(row.totalExcludingTax) &&
    (present(row.currency) || count(row.currencyId));
}

export function failureStatus(text) {
  if (/monthly API budget|rate limit|too many requests/i.test(text)) return blocked('Call budget or rate limit');
  if (/forbidden|insufficient permissions|cloudflare|authentication|invalid.*credentials/i.test(text))
    return blocked('Provider access denied');
  if (/no compatible|method not allowed|not found|unsupported endpoint/i.test(text))
    return gap('Provider route or record unavailable');
  if (/validation|invalid arguments/i.test(text)) return error('Provider rejected the input');
  return error('Tool returned an error');
}

export function managementQuestions(reader, { latest, previous }, inputs = {}) {
  const call = (tool, args, check) => reader(tool, args, check);
  const billing = (period, check) => call('boond_billing_report', period, check);
  const invoice = check => {
    const readDetail = id => call('boond_invoices_get', { id }, evidence =>
      evidence.data?.invoice?.id === id ? check(evidence) : gap('Invoice detail returned a different or missing ID'));
    if (inputs.invoice) return readDetail(inputs.invoice);
    return call('boond_invoices_search', one, async ({ data }) => {
      if (!pagination(data?.pagination, 1) || !Array.isArray(data.invoices)) return error('Invoice page shape could not be verified');
      const id = data.invoices[0]?.id;
      return present(id) ? readDetail(id) : empty('No invoice ID for the detail check');
    });
  };
  const accounts = check => call('boond_banking_accounts_search', {}, check);
  const requireId = (id, label, check) => id ? check(id) : blocked('Supply a known ' + label + ' ID');
  const pagedRecord = (tool, args, label, pattern) => call(tool, args, ({ text }) => {
    if (/^No (?:projects|opportunities|time reports) found\./i.test(text)) return empty('No matching ' + label);
    return pattern.test(text) && !/\bundefined\b/.test(text) ? pass('Business fields verified') : gap('Required ' + label + ' fields missing');
  });

  return [
    ['CFO', 'How much did we invoice excluding tax last month?', () => billing(latest, ({ data }) =>
      checkMetric(data, latest, 'invoicedTurnover') ? pass('Verified invoice-date turnover') : gap('Turnover or period missing'))],
    ['CFO', 'What gross contributive invoiced margin did we earn last month?', () => billing(latest, ({ data }) =>
      checkMetric(data, latest, 'grossContributiveMargin') ? pass('Verified invoice-date margin') : gap('Margin or period missing'))],
    ['CFO', 'How did invoiced turnover change from the preceding month?', () => billing(latest, ({ data }) =>
      !checkMetric(data, latest, 'invoicedTurnover') ? gap('Current-period turnover missing') :
        billing(previous, ({ data: prior }) => checkMetric(prior, previous, 'invoicedTurnover')
          ? pass('Two complete reporting periods available; calculate the change from those figures')
          : gap('Prior-period turnover missing')))],
    ['CFO', 'How much turnover and margin came from a selected agency last month?', () =>
      requireId(inputs.agency, 'agency', id => billing({ ...latest, agencyIds: [id] }, ({ data }) => {
        const row = data?.byAgency?.find(item => item.agency?.id === id);
        return data?.basis === 'invoiceDate' && data.startDate === latest.startDate &&
          data.endDate === latest.endDate && present(row?.agency?.name) &&
          finite(row.invoicedTurnover) && finite(row.grossContributiveMargin)
          ? pass('Verified agency-specific results') : gap('Agency or finance indicators missing');
      }))],
    ['CFO', 'How many invoices and credit notes were issued last month?', () =>
      call('boond_invoices_search', { ...latest, ...one }, ({ data }) =>
        pagination(data?.pagination, 1) && Array.isArray(data.invoices) &&
        data.invoices.length === Math.min(data.pagination.total, 1) &&
        data.invoices.every(row => present(row.id) && date(row.issuedAt) &&
          row.issuedAt.slice(0, 10) >= latest.startDate && row.issuedAt.slice(0, 10) <= latest.endDate)
          ? pass('Verified bounded page and provider count') : gap('Invoice dates or count missing'))],
    ['CFO', 'Can we inspect a credit note and its invoiced amount?', () =>
      call('boond_invoices_search', { ...one, creditNote: true }, ({ data }) => {
        if (!pagination(data?.pagination, 1) || !Array.isArray(data.invoices)) return gap('Credit-note pagination missing');
        if (data.pagination.total === 0 && data.invoices.length === 0) return empty('Boond reports no matching credit notes');
        const row = data.invoices[0];
        return data.invoices.length === 1 && row?.creditNote === true && present(row.id) &&
          finite(row.totalExcludingTax) && (present(row.currency) || count(row.currencyId))
          ? pass('Credit note, amount and currency reference verified') : gap('Credit-note filter, amount or currency unresolved');
      })],
    ['CFO', 'What are the reported cash balances and as-of dates by bank account?', () =>
      accounts(({ data }) => {
        if (!Array.isArray(data?.accounts)) return gap('Structured bank balances unavailable');
        if (!data.accounts.length) return empty('No visible bank accounts');
        const complete = data.accounts.filter(row => present(row.id) && finite(row.reportedBalance) &&
          /^[A-Z]{3}$/.test(row.currency ?? '') && date(row.balanceAsOf)).length;
        return complete === data.accounts.length ? pass('Dated balances with explicit currencies') :
          gap(`${complete}/${data.accounts.length} visible accounts have a balance, currency and as-of date`);
      })],
    ['CFO', 'What is left to reconcile on the latest transaction for a selected account?', () =>
      requireId(inputs.account, 'bank account', accountId => call('boond_banking_transactions_search',
        { ...one, accountId }, ({ data }) => {
          if (!pagination(data?.pagination, 1) || !Array.isArray(data.transactions)) return gap('Transaction pagination missing');
          if (data.pagination.total === 0 && data.transactions.length === 0) return empty('No transactions reported');
          const row = data.transactions[0];
          return data.transactions.length === 1 && row?.accountId === accountId && date(row.date) &&
            finite(row.amount) && finite(row.amountToReconcile) && (count(row.currency) || present(row.currency))
            ? pass('Bank account, currency and reconciliation fields verified on the sample')
            : gap('Reconciliation fields or account linkage missing');
        }))],
    ['CFO', 'Can we confirm the amount, customer and payment dates on a selected invoice?', () =>
      invoice(({ data }) => sourcedInvoice(data) && (present(data.invoice.companyName) || present(data.invoice.billToName)) &&
        date(data.invoice.dueDate) && date(data.invoice.paidAt)
        ? pass('Customer, amount, due date and recorded payment date verified')
        : gap('Sample lacks a dated payment or another required field; missing payment date is not arrears evidence'))],
    ['Manager', 'Which sampled sales opportunity has enough information for pipeline review?', () =>
      call('boond_opportunities_search', one, ({ data, text }) => {
        if (/^No opportunities found\./i.test(text)) return empty('No visible opportunities');
        const row = data?.opportunities?.[0];
        return present(row?.id) && (present(row.status) || count(row.status)) && finite(row.value) &&
          (count(row.currencyId) || /^[A-Z]{3}$/.test(row.currency ?? ''))
          ? pass('Opportunity status, value and currency reference verified')
          : gap('Pipeline value, status or currency could not be verified');
      })],
    ['Manager', 'How many actions started across the visible perimeter last month?', () =>
      call('boond_actions_search', { ...latest, countOnly: true }, ({ data }) =>
        count(data?.total) ? pass('Verified provider total') : gap('Action total missing'))],
    ['Manager', 'How many actions started for a specific responsible manager last month?', () =>
      requireId(inputs.manager, 'responsible manager resource', managerId =>
        call('boond_actions_search', { ...latest, managerId, countOnly: true }, ({ data }) =>
          count(data?.total) ? pass('Manager-filtered action total verified') : gap('Manager-scoped count missing')))],
    ['Manager', 'Who is assigned to the Madrid office?', () =>
      requireId(inputs.madridAgency, 'Madrid office agency', agencyId =>
        call('boond_resources_search', { agencyId, page: 1, limit: 50 }, ({ data }) => {
          if (!pagination(data?.pagination, 50) || !Array.isArray(data.resources))
            return gap('Agency-scoped roster shape unavailable');
          if (data.pagination.total > 50) return gap('Roster spans additional pages');
          if (data.resources.length !== data.pagination.total ||
              new Set(data.resources.map(row => row.id)).size !== data.resources.length ||
              data.resources.some(row => row.agencyId !== agencyId || !present(row.id) ||
                (!present(row.firstName) && !present(row.lastName))))
            return gap('Named roster or agency links incomplete');
          return pass('Complete visible roster for the supplied Madrid agency ID');
        }))],
    ['CFO', 'What monthly contract salary is on record for a specific authorized resource?', () =>
      requireId(inputs.payrollResource, 'payroll resource', resourceId =>
        call('boond_resource_compensation_get', { resourceId }, ({ data }) =>
          data?.resourceId === resourceId && Array.isArray(data.contracts) && data.contracts.some(row =>
            present(row.id) && date(row.startDate) && finite(row.monthlySalary))
            ? pass('Linked contract date and provider monthly salary verified; no annual inference')
            : gap('No usable linked contract salary')))],
    ['Manager', 'What leave balance does Boond report for an authorized team member?', () =>
      requireId(inputs.leaveResource, 'leave resource', resourceId =>
        call('boond_absence_balances_get', { resourceId }, ({ data }) =>
          data?.resourceId === resourceId && Array.isArray(data.balances) &&
          data.balances.some(row => present(row.type) && present(row.period) && count(row.year) &&
            row.quotaExists === true && finite(row.remainingAfterUsed) && finite(row.remainingAfterAsked))
            ? pass('Leave account period and both provider balances verified')
            : gap('No verified leave quota or balance for this resource')))],
    ['Manager', 'What status can we verify on a visible delivery project?', () =>
      pagedRecord('boond_projects_search', one, 'project',
        /ID:\s*\S+[\s\S]*?Status:\s*(?!unknown\b|null\b|undefined\b)\S+/i)],
    ['Manager', 'How much regular time was recorded on a sampled timesheet last month, and in what unit?', () =>
      call('boond_timereports_search', { ...one, startMonth: latest.startDate.slice(0, 7),
        endMonth: latest.startDate.slice(0, 7) }, ({ text, data }) => {
        if (/^No time reports found\./i.test(text)) return empty('No timesheets in the month');
        const row = data?.reports?.[0];
        return present(row?.id) && row.term === latest.startDate.slice(0, 7) && finite(row.regularDays)
          ? pass('Month and provider regular-day units verified') : gap('Timesheet month or explicit regular days missing');
      })],
    ['CTO', 'How many upstream requests have we used and how many remain this month?', () =>
      call('boond_api_usage_get', {}, ({ data }) => {
        if (!count(data?.upstreamAttempts) || !count(data?.cacheHits) || !count(data?.coalescedReads))
          return gap('Quota telemetry missing');
        const budget = data.monthlyBudget;
        return count(budget?.used) && count(budget?.limit) && count(budget?.remaining) &&
          /^\d{4}-\d{2}$/.test(budget.month) && budget.remaining === Math.max(0, budget.limit - budget.used)
          ? pass('Monthly ledger and process counters verified') : gap('Process counters available; monthly ledger is unconfigured');
      })],
    ['CTO', 'Which authenticated Boond identity serves the connector?', () =>
      call('boond_current_user_get', {}, ({ text }) =>
        /Current User: (?!undefined|null)\S+/i.test(text) && /^ID: (?!undefined|null)\S+/m.test(text)
          ? pass('Authenticated provider identity verified') : gap('Provider identity missing'))],
    ['CTO', 'Can we resolve known document IDs in one request and identify missing records?', () =>
      inputs.documents?.length ? call('boond_documents_viewer_get', { ids: inputs.documents }, ({ data }) => {
        if (!Array.isArray(data?.documents) || !Array.isArray(data.missingIds)) return gap('Document response missing explicit coverage');
        const resolved = data.documents.map(row => row?.id);
        const evidence = [...resolved, ...data.missingIds];
        return evidence.length === inputs.documents.length && new Set(evidence).size === inputs.documents.length &&
          evidence.every(id => inputs.documents.includes(id)) && resolved.length > 0
          ? pass('Known IDs accounted for in one connector request') : gap('No resolved records or incomplete coverage');
      }) : blocked('Supply one or more known document IDs')],
  ].map(([role, question, run], index) => ({ id: index + 1, role, question, run }));
}

export function createManagementReader(invoke) {
  const pending = new Map();
  return async (tool, args, check) => {
    const key = JSON.stringify([tool, Object.entries(args).sort(([a], [b]) => a.localeCompare(b))]);
    if (!pending.has(key)) pending.set(key, invoke(tool, args));
    const reply = await pending.get(key);
    if (!reply.result) return reply;
    const { result } = reply;
    const text = textBlocks(result);
    if (result.isError) return failureStatus(text);
    if (!text.trim() && !result.structuredContent) return error('No response content');
    return check({ text, data: result.structuredContent });
  };
}
