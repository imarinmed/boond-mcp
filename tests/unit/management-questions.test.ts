import { describe, expect, it, vi } from 'vitest';
import { createManagementReader, managementQuestions, reportingPeriods } from '../../scripts/management-questions.mjs';

const windows = reportingPeriods(new Date('2026-11-30T23:30:00Z'));

describe('management question contracts', () => {
  it('uses completed Madrid local months and provides twenty distinct questions', () => {
    expect(windows).toEqual({
      latest: { startDate: '2026-11-01', endDate: '2026-11-30' },
      previous: { startDate: '2026-10-01', endDate: '2026-10-31' },
    });
    const questions = managementQuestions(vi.fn(), windows);
    expect(questions).toHaveLength(20);
    expect(new Set(questions.map(question => question.question)).size).toBe(20);
  });

  it('reuses one two-metric result across three questions and accepts genuine zeros', async () => {
    const invoke = vi.fn(async (_tool, dates) => ({ result: {
      content: [{ type: 'text', text: 'fixture' }],
      structuredContent: { ...dates, basis: 'invoiceDate', overall: { invoicedTurnover: 0, grossContributiveMargin: 0 } },
    } }));
    const questions = managementQuestions(createManagementReader(invoke), windows);
    for (const question of questions.slice(0, 3)) {
      expect((await question.run()).status).toBe('PASS');
    }
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('verifies evidence for all twenty questions with explicitly scoped fixtures', async () => {
    const pagination = { page: 1, limit: 1, total: 1 };
    const fixtures = {
      boond_invoices_get: { invoice: { id: '60', issuedAt: '2026-11-02', totalExcludingTax: 800, currency: 'EUR',
        companyName: 'Fixture customer', dueDate: '2026-11-20', paidAt: '2026-11-18' } },
      boond_banking_accounts_search: { accounts: [{ id: '65', reportedBalance: 0, currency: 'EUR', balanceAsOf: '2026-11-30' }] },
      boond_banking_transactions_search: { pagination,
        transactions: [{ id: '71', accountId: '65', date: '2026-11-30', amount: 100, amountToReconcile: 0, currency: 0 }] },
      boond_opportunities_search: { opportunities: [{ id: '70', status: 0, value: 0, currencyId: 0 }] },
      boond_actions_search: { total: 0 },
      boond_resources_search: { pagination: { ...pagination, limit: 50 },
        resources: [{ id: '72', agencyId: '45', firstName: 'Fixture' }] },
      boond_resource_compensation_get: { resourceId: '72',
        contracts: [{ id: '73', startDate: '2026-11-30', monthlySalary: 150 }] },
      boond_absence_balances_get: { resourceId: '72', balances: [
        { type: 'Holiday', period: 'JanuaryToDecember', year: 2026, quotaExists: true, remainingAfterUsed: 2, remainingAfterAsked: 0 },
      ] },
      boond_timereports_search: { reports: [{ id: '74', term: '2026-11', regularDays: 0 }] },
      boond_api_usage_get: { upstreamAttempts: 16, cacheHits: 3, coalescedReads: 2,
        monthlyBudget: { used: 16, limit: 500, remaining: 484, month: '2026-11' } },
      boond_documents_viewer_get: { documents: [{ id: '75' }], missingIds: ['76'] },
    };
    const text = { boond_current_user_get: 'Current User: Fixture\nID: 1', boond_projects_search: 'Fixture (ID: 17)\nStatus: active' };
    const invoke = vi.fn(async (tool: string, args: Record<string, unknown>) => {
      const structuredContent = tool === 'boond_billing_report' ? {
        ...args, basis: 'invoiceDate', overall: { invoicedTurnover: 150, grossContributiveMargin: 20 },
        byAgency: [{ agency: { id: '45', name: 'Fixture office' }, invoicedTurnover: 100, grossContributiveMargin: 12 }],
      } : tool === 'boond_invoices_search' ? {
        pagination, invoices: [{ id: '60', creditNote: args['creditNote'] === true,
          issuedAt: '2026-11-12', currency: 'EUR', totalExcludingTax: 100 }],
      } : fixtures[tool as keyof typeof fixtures];
      return { result: { content: [{ type: 'text', text: text[tool as keyof typeof text] ?? 'Fixture evidence' }], structuredContent } };
    });
    const questions = managementQuestions(createManagementReader(invoke), windows, {
      agency: '45', madridAgency: '45', account: '65', manager: '72',
      payrollResource: '72', leaveResource: '72', documents: ['75', '76'],
    });
    for (const question of questions) {
      expect((await question.run()).status, question.question).toBe('PASS');
    }
    expect(invoke.mock.calls.filter(([tool]) => tool === 'boond_invoices_search')).toHaveLength(3);
    expect(invoke.mock.calls.filter(([tool]) => tool === 'boond_actions_search')).toHaveLength(2);
  });

  it('verifies a selected invoice in one call and rejects mismatched detail', async () => {
    let returnedId = '60';
    const invoke = vi.fn(async () => ({ result: {
      content: [{ type: 'text', text: 'fixture' }],
      structuredContent: { invoice: { id: returnedId, issuedAt: '2026-11-02', totalExcludingTax: 0,
        currency: 'EUR', companyName: 'Fixture customer', dueDate: '2026-11-20', paidAt: '2026-11-18' } },
    } }));
    const first = managementQuestions(createManagementReader(invoke), windows, { invoice: '60' });
    expect((await first[8]!.run()).status).toBe('PASS');
    expect(invoke).toHaveBeenCalledExactlyOnceWith('boond_invoices_get', { id: '60' });
    returnedId = '61';
    const mismatch = managementQuestions(createManagementReader(invoke), windows, { invoice: '60' });
    expect((await mismatch[8]!.run()).status).toBe('GAP');
  });

  it('distinguishes partial balances, an unconfigured cap and unavailable office assignments', async () => {
    const invoke = vi.fn(async (tool: string) => ({ result: {
      content: [{ type: 'text', text: 'fixture' }],
      structuredContent: tool === 'boond_banking_accounts_search'
        ? { accounts: [{ id: '41', reportedBalance: 0, currency: 'EUR', balanceAsOf: null }] }
        : { monthlyBudget: null, upstreamAttempts: 1, cacheHits: 0, coalescedReads: 0 },
    } }));
    const questions = managementQuestions(createManagementReader(invoke), windows);
    expect((await questions[6]!.run()).status).toBe('GAP');
    expect((await questions[12]!.run()).status).toBe('BLOCKED');
    expect((await questions[17]!.run()).status).toBe('GAP');
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});
