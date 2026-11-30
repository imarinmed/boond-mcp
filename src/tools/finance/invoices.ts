/**
 * Invoice tools registration
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { BoondAPIClient } from '../../api/client.js';
import type { InvoiceRead } from '../../api/invoice-data.js';
import {
  billingReportSchema,
  searchInvoicesSchema,
  createInvoiceSchema,
  invoiceIdSchema,
  updateInvoiceWithIdSchema,
} from '../../types/schemas.js';
import type { Invoice } from '../../types/boond.js';
import { handleSearchError, handleToolError } from '../../utils/error-handling.js';
import { pickCompanyId, pickStatus, pickTotal } from '../../utils/normalization.js';
import { READ_TOOL_ANNOTATIONS, WRITE_TOOL_ANNOTATIONS } from '../../utils/tool-registry.js';
import { dryRunSchema, dryRunResponse } from '../../utils/dry-run.js';

function toInvoiceRecord(invoice: Invoice): Record<string, unknown> {
  return invoice as unknown as Record<string, unknown>;
}

function invoiceSummary(invoice: InvoiceRead) {
  const kind = invoice.creditNote ? 'Credit note' : 'Invoice';
  const currency = invoice.currency ?? (invoice.currencyId === undefined ? undefined : `currency ID ${invoice.currencyId}`);
  const amount = (value: number | undefined) => value === undefined ? undefined : [value, currency].filter(v => v !== undefined).join(' ');
  const fields: [string, string | number | undefined][] = [
    ['Issue date', invoice.issuedAt],
    ['Client company', invoice.companyName ?? invoice.companyId],
    ['Bill to', invoice.billToName],
    ['Issuing agency', invoice.agencyName ?? invoice.agencyId],
    ['Invoiced excluding tax', amount(invoice.totalExcludingTax)],
    ['Invoiced including tax', amount(invoice.totalIncludingTax)],
    ['State ID', invoice.status],
    ['Due date', invoice.dueDate],
    ['Payment date', invoice.paidAt],
  ];
  return [
    `${kind} ${invoice.reference ? `${invoice.reference} (ID ${invoice.id})` : `#${invoice.id}`}`,
    ...fields.flatMap(([label, value]) => value === undefined ? [] : [`${label}: ${value}`]),
  ].join('\n');
}

/**
 * Format single invoice details
 */
function formatInvoice(invoice: Invoice): string {
  const lines: string[] = [];
  const record = toInvoiceRecord(invoice);
  lines.push(`💰 Invoice: ${invoice.id}`);
  lines.push(`Status: ${pickStatus(record)}`);
  lines.push(`Company: ${pickCompanyId(record)}`);
  lines.push(`Total: ${pickTotal(record)}`);
  if (invoice.issuedAt) lines.push(`Issued: ${invoice.issuedAt}`);
  if (invoice.dueDate) lines.push(`Due Date: ${invoice.dueDate}`);
  if (invoice.paidAt) lines.push(`Paid: ${invoice.paidAt}`);
  if (invoice.description) lines.push(`Description: ${invoice.description}`);
  if (invoice.items && invoice.items.length > 0) {
    lines.push(`Items:`);
    invoice.items.forEach(
      (item: { description: string; quantity: number; unitPrice: number; total: number }) => {
        lines.push(`  - ${item.description}: ${item.quantity} x ${item.unitPrice} = ${item.total}`);
      }
    );
  }
  if (invoice.createdAt) lines.push(`Created: ${invoice.createdAt}`);
  if (invoice.updatedAt) lines.push(`Updated: ${invoice.updatedAt}`);

  return lines.join('\n');
}

export function registerInvoiceTools(server: McpServer, client: BoondAPIClient): void {
  /**
   * boond_invoices_search - Search invoices
   */
  server.registerTool(
    'boond_invoices_search',
    {
      description: 'Search invoices and credit notes by issue date, optional creation or service period, keywords, or agency. Returns invoiced amounts, agency and client. For complete invoice-date turnover or margin, use boond_billing_report.',
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: searchInvoicesSchema.shape,
    },
    async params => {
      try {
        const validated = searchInvoicesSchema.parse(params);
        const result = await client.searchInvoices(validated);
        return {
          content: [{
            type: 'text',
            text: [`${result.pagination.total} matching invoices and credit notes. Page ${result.pagination.page}.`,
              ...result.data.map(invoiceSummary)].join('\n\n'),
          }],
          structuredContent: { invoices: result.data, pagination: result.pagination },
        };
      } catch (error) {
        return handleSearchError(error, 'invoices');
      }
    }
  );

  /**
   * boond_invoices_get - Get invoice by ID
   */
  server.registerTool(
    'boond_invoices_get',
    {
      description: 'Get an invoice by ID with invoiced amounts, issue date, billing customer and issuing entity.',
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: invoiceIdSchema.shape,
    },
    async params => {
      try {
        const validated = invoiceIdSchema.parse(params);
        const invoice = await client.getInvoice(validated.id);
        return {
          content: [{ type: 'text', text: invoiceSummary(invoice) }],
          structuredContent: { invoice },
        };
      } catch (error) {
        return handleToolError(error, 'retrieving', 'Invoice');
      }
    }
  );

  server.registerTool(
    'boond_billing_report',
    {
      description: 'Get Boond’s official invoiced turnover excluding tax and gross contributive invoiced margin by invoice issue date. Optionally compare individual agency IDs. Values are in Boond reporting currency.',
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: billingReportSchema.shape,
    },
    async params => {
      try {
        const result = await client.getBillingReport(billingReportSchema.parse(params));
        const lines = [result.overall, ...result.byAgency].map(row =>
          `${row.agency ? `${row.agency.name} (agency ${row.agency.id})` : 'Overall'}: ` +
          `invoiced turnover excl. tax ${row.invoicedTurnover ?? 'unavailable'}; ` +
          `gross contributive invoiced margin ${row.grossContributiveMargin ?? 'unavailable'}`
        );
        return {
          content: [{ type: 'text', text: [`Boond Global Synthesis · invoice issue dates ${result.startDate} through ${result.endDate}`, ...lines].join('\n') }],
          structuredContent: result,
        };
      } catch (error) {
        return handleToolError(error, 'retrieving', 'Billing report');
      }
    }
  );

  /**
   * boond_invoices_create - Create new invoice
   */
  server.registerTool(
    'boond_invoices_create',
    {
      description: 'Create a new invoice',
      annotations: WRITE_TOOL_ANNOTATIONS,
      inputSchema: createInvoiceSchema.merge(dryRunSchema).shape,
    },
    async params => {
      try {
        const validated = createInvoiceSchema.merge(dryRunSchema).parse(params);
        const { dryRun, ...data } = validated;
        if (dryRun) {
          return dryRunResponse('Create Invoice', data);
        }

        const invoice = await client.createInvoice(data);
        const text = formatInvoice(invoice);

        return {
          content: [
            {
              type: 'text',
              text: `Invoice created successfully!\n\n${text}`,
            },
          ],
        };
      } catch (error) {
        return handleToolError(error, 'creating', 'Invoice');
      }
    }
  );

  /**
   * boond_invoices_update - Update existing invoice
   */
  server.registerTool(
    'boond_invoices_update',
    {
      description: 'Update an existing invoice',
      annotations: WRITE_TOOL_ANNOTATIONS,
      inputSchema: updateInvoiceWithIdSchema.merge(dryRunSchema).shape,
    },
    async params => {
      try {
        const validated = updateInvoiceWithIdSchema.merge(dryRunSchema).parse(params);
        const { dryRun, id, ...updateData } = validated;
        if (dryRun) {
          return dryRunResponse('Update Invoice', { id, ...updateData });
        }

        const invoice = await client.updateInvoice(id, updateData);
        const text = formatInvoice(invoice);

        return {
          content: [
            {
              type: 'text',
              text: `Invoice updated successfully!\n\n${text}`,
            },
          ],
        };
      } catch (error) {
        return handleToolError(error, 'updating', 'Invoice');
      }
    }
  );

  server.registerTool(
    'boond_invoices_delete',
    {
      description: 'Delete an invoice by ID',
      annotations: WRITE_TOOL_ANNOTATIONS,
      inputSchema: invoiceIdSchema.merge(dryRunSchema).shape,
    },
    async params => {
      try {
        const validated = invoiceIdSchema.merge(dryRunSchema).parse(params);
        const { dryRun } = validated;
        if (dryRun) {
          return dryRunResponse('Delete Invoice', { id: validated.id });
        }

        await client.deleteInvoice(validated.id);
        return {
          content: [
            {
              type: 'text',
              text: `Invoice ${validated.id} deleted successfully.`,
            },
          ],
        };
      } catch (error) {
        return handleToolError(error, 'deleting', 'Invoice');
      }
    }
  );
}
