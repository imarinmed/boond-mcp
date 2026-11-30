import { readBoolean, readNumber, readString } from '../utils/normalization.js';

type Link = { id: string; type: string };
export type InvoiceEntity = Link & {
  attributes?: Record<string, unknown>;
  relationships?: Record<string, { data: Link | null }>;
};

export type InvoiceDocument<T> = {
  data: T;
  included?: InvoiceEntity[];
  meta?: { totals?: { rows?: number } };
};

export function invoiceReader(included: InvoiceEntity[] = []) {
  const entities = new Map(included.map(entity => [entity.type + ':' + entity.id, entity]));
  const resolve = (link?: Link | null) => link && entities.get(link.type + ':' + link.id);
  return (invoice: InvoiceEntity) => {
    const fields = invoice.attributes ?? {};
    const orderLink = invoice.relationships?.['order']?.data;
    const order = resolve(orderLink);
    const projectLink = order?.relationships?.['project']?.data;
    const project = resolve(projectLink);
    const companyLink = project?.relationships?.['company']?.data;
    const company = resolve(companyLink);
    const billingDetail = resolve(order?.relationships?.['billingDetail']?.data);
    const agencyLink = project?.relationships?.['agency']?.data;
    const agency = resolve(agencyLink);
    return {
      id: invoice.id,
      reference: readString(fields, ['reference']),
      issuedAt: readString(fields, ['date']),
      createdAt: readString(fields, ['creationDate']),
      updatedAt: readString(fields, ['updateDate']),
      serviceStartDate: readString(fields, ['startDate']),
      serviceEndDate: readString(fields, ['endDate']),
      dueDate: readString(fields, ['expectedPaymentDate']),
      paidAt: readString(fields, ['performedPaymentDate']),
      status: readNumber(fields, ['state']),
      creditNote: readBoolean(fields, ['isCreditNote']),
      closed: readBoolean(fields, ['closed']),
      totalExcludingTax: readNumber(fields, ['turnoverInvoicedExcludingTax', 'totalExcludingTax']),
      totalIncludingTax: readNumber(fields, ['turnoverInvoicedIncludingTax', 'totalIncludingTax']),
      currencyId: readNumber(fields, ['currency']),
      currency: readString(fields, ['currencyName']),
      orderId: orderLink?.id,
      projectId: projectLink?.id,
      companyId: companyLink?.id,
      companyName: readString(company?.attributes ?? {}, ['name']),
      billToName: readString(fields, ['billingDetailName']) ?? readString(billingDetail?.attributes ?? {}, ['name']),
      agencyId: agencyLink?.id,
      agencyName: readString(fields, ['agencyName']) ?? readString(agency?.attributes ?? {}, ['name']),
    };
  };
}

export type InvoiceRead = ReturnType<ReturnType<typeof invoiceReader>>;

export const billingIndicators = {
  invoicedTurnover: 'turnoverInvoicedExcludingTaxFollowingInvoicesDate',
  grossContributiveMargin: 'marginGrossContributiveInvoicedExcludingTaxFollowingInvoicesDate',
} as const;

export type BillingDocument = {
  meta?: { dates?: { startDate?: string; endDate?: string } };
  data?: {
    attributes?: {
      startDate?: string;
      endDate?: string;
      value?: unknown;
      scorecard?: { reference?: string; category?: string };
    };
  }[];
};
