import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { BoondAPIClient } from '../../api/client.js';
import type { BankingAccount } from '../../types/boond.js';
import { bankingTransactionsSchema, bankingAccountIdSchema } from '../../types/schemas.js';
import { handleSearchError, handleToolError } from '../../utils/error-handling.js';
import { READ_TOOL_ANNOTATIONS } from '../../utils/tool-registry.js';

function accountSummary(account: BankingAccount) {
  // The documented banking list maps the string 'amount' to the account name.
  // Never treat it as a balance or copy the raw account payload into MCP.
  return {
    id: account.id,
    name: account.name ?? (typeof account.amount === 'string' ? account.amount : null),
    currency: account.currency && /^[A-Z]{3}$/.test(account.currency) ? account.currency : null,
    reportedBalance: typeof account.balance === 'number' && Number.isFinite(account.balance)
      ? account.balance : null,
    balanceAsOf: account.balanceDate ?? null,
  };
}

function accountText(account: ReturnType<typeof accountSummary>) {
  const basis = account.balanceAsOf ?? 'date unavailable';
  const balance = account.reportedBalance === null ? 'unavailable'
    : [account.reportedBalance, account.currency ?? 'currency unavailable', basis].join(' · ');
  return `Account ${account.name ?? ''} (ID: ${account.id}) · Reported balance: ${balance}`;
}

export function registerBankingTools(server: McpServer, client: BoondAPIClient): void {
  server.registerTool(
    'boond_banking_accounts_search',
    {
      description: 'List visible banking accounts and any explicitly reported balance, currency and balance date. A bank connection does not imply a cash balance.',
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: {},
    },
    async () => {
      try {
        const result = await client.searchBankingAccounts();
        const accounts = result.data.map(accountSummary);
        return {
          content: [{ type: 'text', text: accounts.map(accountText).join('\n') || 'No banking accounts found.' }],
          structuredContent: { accounts },
        };
      } catch (error) {
        return handleSearchError(error, 'banking accounts');
      }
    }
  );

  server.registerTool(
    'boond_banking_accounts_get',
    {
      description: 'Get a visible bank account by ID with any explicitly reported balance, currency and balance date.',
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: bankingAccountIdSchema.shape,
    },
    async ({ id }) => {
      try {
        const account = accountSummary(await client.getBankingAccount(id));
        return { content: [{ type: 'text', text: accountText(account) }], structuredContent: { account } };
      } catch (error) {
        return handleToolError(error, 'retrieving', 'Banking account');
      }
    }
  );

  server.registerTool(
    'boond_banking_transactions_search',
    {
      description: 'Get recent transactions and provider reconciliation amounts for one visible account. Reports a page and never infers cash balances.',
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: bankingTransactionsSchema.shape,
    },
    async ({ accountId, ...filters }) => {
      try {
        const result = await client.searchBankingTransactions(accountId, filters);
        const transactions = result.data.map(row => ({
          id: row.id, accountId: row.accountId, amount: row.amount, currency: row.currency,
          date: row.date, description: row.description, type: row.type, state: row.state,
          amountToReconcile: row.totalAmountToReconcile,
        }));
        return {
          content: [{ type: 'text', text: transactions.map(row =>
            `Transaction ${row.id} · ${row.date ?? 'date unavailable'} · Amount: ${row.amount ?? 'unavailable'} · To reconcile: ${row.amountToReconcile ?? 'unavailable'}`
          ).join('\n') || 'No transactions found.' }],
          structuredContent: { transactions, pagination: result.pagination },
        };
      } catch (error) {
        return handleSearchError(error, 'banking transactions');
      }
    }
  );
}
