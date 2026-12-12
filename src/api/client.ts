/**
 * BoondManager API Client
 * Handles authentication, requests, and error handling for BoondManager API
 *
 * HTTP Status Code Mapping:
 * - 400: Bad Request - invalid parameters or malformed request
 * - 401: Unauthorized - check API token, missing or invalid authentication
 * - 404: Not Found - resource doesn't exist or endpoint not available
 * - 422: Validation Error - check field values, input validation failed
 * - 500/502/503/504: Server Error - temporary server issue, try again later
 */

import { createHmac } from 'crypto';
import { RequestBudget, type RequestBudgetConfig } from './request-budget.js';

import type {
  Candidate,
  Company,
  Contact,
  Resource,
  Project,
  TimeReport,
  Absence,
  Opportunity,
  Quotation,
  SearchResponse,
  Delivery,
  Action,
  Invoice,
  Purchase,
  Order,
  BankingAccount,
  BankingTransaction,
  ExpenseReport,
  Agency,
  BusinessUnit,
  Account,
  Document,
  App,
  Setting,
  Alert,
  Contract,
  Flag,
  Perimeter,
  CurrentUser,
} from '../types/boond.js';
import type {
  SearchParams,
  SearchActions,
  SearchInvoices,
  BillingReportInput,
  CreateCandidate,
  UpdateCandidate,
  CreateCompany,
  UpdateCompany,
  CreateContact,
  UpdateContact,
  CreateResource,
  UpdateResource,
  CreateContract,
  UpdateContract,
  CreateOpportunity,
  UpdateOpportunity,
  CreateQuotation,
  UpdateQuotation,
  SearchProjects,
  CreateProject,
  UpdateProject,
  SearchTimeReports,
  CreateTimeReport,
  UpdateTimeReport,
  SearchAbsences,
  CreateAbsence,
  UpdateAbsence,
  CreateDelivery,
  UpdateDelivery,
  CreateAction,
  UpdateAction,
  CreateInvoice,
  UpdateInvoice,
  CreatePurchase,
  UpdatePurchase,
  CreateOrder,
  UpdateOrder,
  SearchExpenseReports,
  CreateExpenseReport,
  UpdateExpenseReport,
  CreateAgency,
  UpdateAgency,
  CreateBusinessUnit,
  UpdateBusinessUnit,
  CreateAccount,
  UpdateAccount,
  UpdateDocument,
  UpdateSetting,
} from '../types/schemas.js';
import { classifyError } from '../utils/error-classification.js';
import {
  billingIndicators,
  invoiceReader,
  type BillingDocument,
  type InvoiceDocument,
  type InvoiceEntity,
  type InvoiceRead,
} from './invoice-data.js';

type BoondJwtMode = 'normal' | 'god';

type JsonApiEntity = {
  id: string;
  attributes?: Record<string, unknown>;
  relationships?: unknown;
};

function toCamelCase(value: string): string {
  return value.replace(/[_-]([a-z])/g, (_, char: string) => char.toUpperCase());
}

function normalizeKeys(record: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    normalized[toCamelCase(key)] = value;
  }
  return normalized;
}

function extractRelationshipIds(relationships: unknown): Record<string, unknown> {
  if (!relationships || typeof relationships !== 'object') {
    return {};
  }

  const output: Record<string, unknown> = {};
  for (const [relName, relValue] of Object.entries(relationships as Record<string, unknown>)) {
    if (!relValue || typeof relValue !== 'object' || !('data' in relValue)) {
      continue;
    }

    const data = (relValue as { data?: unknown }).data;
    const normalizedName = toCamelCase(relName);

    if (Array.isArray(data)) {
      const ids = data
        .map(item => {
          if (item && typeof item === 'object' && 'id' in item) {
            return String((item as { id: unknown }).id);
          }
          return undefined;
        })
        .filter((id): id is string => Boolean(id));

      if (ids.length > 0) {
        output[`${normalizedName}Ids`] = ids;
      }
      continue;
    }

    if (data && typeof data === 'object' && 'id' in data) {
      output[`${normalizedName}Id`] = String((data as { id: unknown }).id);
    }
  }

  return output;
}

function applyAliases(record: Record<string, unknown>): Record<string, unknown> {
  const aliases: Array<{ target: string; sources: string[] }> = [
    {
      target: 'status',
      sources: [
        'state',
        'workflowState',
        'currentState',
        'activity',
        'enabled',
        'validationStatus',
        'workflowStatus',
      ],
    },
    { target: 'email', sources: ['email1', 'email_1', 'mail', 'primaryEmail'] },
    { target: 'firstName', sources: ['firstname', 'givenName'] },
    { target: 'lastName', sources: ['lastname', 'familyName'] },
    {
      target: 'name',
      sources: ['title', 'reference', 'label', 'projectName', 'projectTitle', 'fullName'],
    },
    { target: 'companyId', sources: ['clientId', 'customerId', 'accountId'] },
    { target: 'projectId', sources: ['missionId', 'assignmentId'] },
    { target: 'resourceId', sources: ['dependsOnId', 'consultantId'] },
    { target: 'total', sources: ['amount', 'amountTotal', 'totalAmount', 'sum'] },
    {
      target: 'dailyRate',
      sources: [
        'rate',
        'tjm',
        'dailySellRate',
        'salesDailyRate',
        'saleDailyRate',
        'averageDailyRate',
      ],
    },
    { target: 'hourlyRate', sources: ['hourRate'] },
    {
      target: 'salaryAnnual',
      sources: ['annualSalary', 'yearlySalary', 'salary', 'grossAnnualSalary'],
    },
    {
      target: 'hours',
      sources: ['duration', 'workedHours', 'quantity', 'time', 'nbHours', 'numberOfHours'],
    },
    { target: 'date', sources: ['workDate', 'day', 'workedOn', 'reportedAt', 'startsAt'] },
  ];

  for (const alias of aliases) {
    if (record[alias.target] !== undefined && record[alias.target] !== null) {
      continue;
    }

    const sourceKey = alias.sources.find(
      source => record[source] !== undefined && record[source] !== null
    );
    if (sourceKey) {
      record[alias.target] = record[sourceKey];
    }
  }

  if (!record['fullName']) {
    const firstName = typeof record['firstName'] === 'string' ? record['firstName'] : '';
    const lastName = typeof record['lastName'] === 'string' ? record['lastName'] : '';
    const fullName = `${firstName} ${lastName}`.trim();
    if (fullName.length > 0) {
      record['fullName'] = fullName;
    }
  }

  if (!record['email']) {
    const emails = record['emails'];
    if (Array.isArray(emails)) {
      const firstEmail = emails.find(value => typeof value === 'string') as string | undefined;
      if (firstEmail) {
        record['email'] = firstEmail;
      }
    } else if (emails && typeof emails === 'object') {
      const candidate = Object.values(emails as Record<string, unknown>).find(
        value => typeof value === 'string'
      );
      if (typeof candidate === 'string') {
        record['email'] = candidate;
      }
    }
  }

  if (record['status'] === undefined || record['status'] === null) {
    const isActive = record['isActive'];
    if (typeof isActive === 'boolean') {
      record['status'] = isActive ? 'active' : 'inactive';
    }
  }

  return record;
}

function isJsonResponse(contentType: string | null): boolean {
  const mediaType = contentType?.split(';', 1)[0]?.trim().toLowerCase();
  return mediaType === 'application/json' || Boolean(mediaType?.endsWith('+json'));
}

function positivePageValue(value: string | null, fallback: number): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeJsonApiEntity(entity: JsonApiEntity): Record<string, unknown> {
  const normalizedAttributes = normalizeKeys(entity.attributes ?? {});
  const relationshipIds = extractRelationshipIds(entity.relationships);
  return applyAliases({
    id: entity.id,
    ...normalizedAttributes,
    ...relationshipIds,
  });
}

function getApiStatusCode(error: unknown): number | undefined {
  if (!error || typeof error !== 'object' || !('statusCode' in error)) {
    return undefined;
  }

  const status = (error as { statusCode?: unknown }).statusCode;
  return typeof status === 'number' ? status : undefined;
}

function shouldShortCircuitFallback(error: unknown): boolean {
  const classification = classifyError(error).classification;
  return classification === 'permission_denied' || classification === 'provider_blocked';
}

function toYearMonth(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value.slice(0, 7);
  }

  const year = parsed.getUTCFullYear();
  const month = String(parsed.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

type BoondAuthConfig =
  | {
      type: 'x-token';
      apiToken: string;
    }
  | {
      type: 'x-jwt-client';
      clientToken: string;
      clientKey: string;
      userToken: string;
      mode?: BoondJwtMode;
    };

/**
 * Base API error class
 */
export class ApiError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public code: string
  ) {
    super(message);
    this.name = 'ApiError';
    Object.setPrototypeOf(this, ApiError.prototype);
  }
}

/**
 * 400 Bad Request error
 */
export class BadRequestError extends ApiError {
  constructor(message: string, code: string = 'BAD_REQUEST') {
    super(400, message, code);
    this.name = 'BadRequestError';
    Object.setPrototypeOf(this, BadRequestError.prototype);
  }
}

/**
 * 401 Authentication error
 */
export class AuthenticationError extends ApiError {
  constructor(message: string = 'Authentication failed', code: string = 'AUTH_ERROR') {
    super(401, message, code);
    this.name = 'AuthenticationError';
    Object.setPrototypeOf(this, AuthenticationError.prototype);
  }
}

/**
 * 404 Not Found error
 */
export class NotFoundError extends ApiError {
  constructor(message: string = 'Resource not found', code: string = 'NOT_FOUND') {
    super(404, message, code);
    this.name = 'NotFoundError';
    Object.setPrototypeOf(this, NotFoundError.prototype);
  }
}

/**
 * 422 Validation error
 */
export class ValidationError extends ApiError {
  constructor(message: string = 'Validation failed', code: string = 'VALIDATION_ERROR') {
    super(422, message, code);
    this.name = 'ValidationError';
    Object.setPrototypeOf(this, ValidationError.prototype);
  }
}

/**
 * 500 Server error
 */
export class ServerError extends ApiError {
  constructor(message: string = 'Server error', code: string = 'SERVER_ERROR') {
    super(500, message, code);
    this.name = 'ServerError';
    Object.setPrototypeOf(this, ServerError.prototype);
  }
}

/**
 * BoondManager API Client
 * Handles all API requests with authentication and error handling
 */
export class BoondAPIClient {
  private baseUrl: string;
  private authConfig: BoondAuthConfig;
  private requestTimeout: number;
  private readonly budget?: RequestBudget;
  private readonly reads = new Map<string, { expiresAt: number; value: unknown }>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private cacheGeneration = 0;
  private upstreamAttempts = 0;
  private cacheHits = 0;
  private coalescedReads = 0;
  private documentsUnavailableUntil = 0;

  constructor(
    authOrToken: BoondAuthConfig | string,
    baseUrl: string = process.env['BOOND_API_URL'] || 'https://ui.boondmanager.com/api',
    requestTimeout: number = 30000,
    budget?: RequestBudgetConfig,
    private readonly cacheReads = false
  ) {
    this.baseUrl = baseUrl;
    this.authConfig =
      typeof authOrToken === 'string' ? { type: 'x-token', apiToken: authOrToken } : authOrToken;
    this.requestTimeout = requestTimeout;
    if (budget) this.budget = new RequestBudget(budget);
  }

  async getRequestUsage() {
    return {
      monthlyBudget: await this.budget?.status() ?? null,
      upstreamAttempts: this.upstreamAttempts,
      cacheHits: this.cacheHits,
      coalescedReads: this.coalescedReads,
    };
  }

  private static base64UrlEncode(input: string): string {
    return Buffer.from(input)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  }

  private generateJwtClientHeader(): string {
    if (this.authConfig.type !== 'x-jwt-client') {
      throw new AuthenticationError('Invalid authentication configuration');
    }

    const header = {
      alg: 'HS256',
      typ: 'JWT',
    };

    const payload = {
      userToken: this.authConfig.userToken,
      clientToken: this.authConfig.clientToken,
      time: Math.floor(Date.now() / 1000),
      mode: this.authConfig.mode || 'normal',
    };

    const encodedHeader = BoondAPIClient.base64UrlEncode(JSON.stringify(header));
    const encodedPayload = BoondAPIClient.base64UrlEncode(JSON.stringify(payload));
    const dataToSign = `${encodedHeader}.${encodedPayload}`;
    const signature = createHmac('sha256', this.authConfig.clientKey)
      .update(dataToSign)
      .digest('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    return `${dataToSign}.${signature}`;
  }

  private buildAuthHeaders(): Record<string, string> {
    if (this.authConfig.type === 'x-jwt-client') {
      return {
        'X-Jwt-Client-Boondmanager': this.generateJwtClientHeader(),
      };
    }

    return {
      // Legacy compatibility
      'X-Token': this.authConfig.apiToken,
      // Official Boond header name
      'X-Token-BoondManager': this.authConfig.apiToken,
    };
  }

  /**
   * Internal request method
   * Handles HTTP requests with auth headers and error handling
   */
  private async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    endpoint: string,
    body?: unknown,
    raw = false
  ): Promise<T> {
    // Cache only successful reads of specific metadata and frequently reused queries.
    const path = endpoint.split('?', 1)[0];
    const ttl = path === '/application/dictionary' ? 6 * 60 * 60 * 1000
      : path === '/application/current-user' ? 5 * 60 * 1000
      : ['/actions', '/agencies', '/invoices', '/reporting-synthesis'].includes(path ?? '') ? 90_000 : 0;
    if (method !== 'GET') {
      this.cacheGeneration++;
      this.reads.clear();
      this.inflight.clear();
      this.documentsUnavailableUntil = 0;
      try {
        return await this.requestUpstream(method, endpoint, body, raw);
      } finally {
        this.cacheGeneration++;
        this.reads.clear();
        this.inflight.clear();
      }
    }
    if (!this.cacheReads || !ttl) {
      return this.requestUpstream(method, endpoint, body, raw);
    }
    const key = `${raw}:${endpoint}`;
    const now = Date.now();
    const cached = this.reads.get(key);
    if (cached && cached.expiresAt > now) {
      this.cacheHits++;
      return structuredClone(cached.value) as T;
    }
    const pending = this.inflight.get(key);
    if (pending) {
      this.coalescedReads++;
      return structuredClone(await pending) as T;
    }
    const generation = this.cacheGeneration;
    const load = this.requestUpstream<T>(method, endpoint, body, raw);
    this.inflight.set(key, load);
    try {
      const result = await load;
      if (generation === this.cacheGeneration) {
        this.reads.delete(key);
        if (this.reads.size >= 128) {
          const oldest = this.reads.keys().next().value;
          if (oldest !== undefined) this.reads.delete(oldest);
        }
        this.reads.set(key, { expiresAt: Date.now() + ttl, value: structuredClone(result) });
      }
      return result;
    } finally {
      if (this.inflight.get(key) === load) this.inflight.delete(key);
    }
  }

  private async requestUpstream<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    endpoint: string,
    body?: unknown,
    raw = false
  ): Promise<T> {
    const url = `${this.baseUrl}${endpoint}`;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'boond-mcp/1.0.0 (https://github.com/imarinmed/boond-mcp)',
      ...this.buildAuthHeaders(),
    };

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.requestTimeout);

      const options: RequestInit = {
        method,
        headers,
        signal: controller.signal,
      };

      if (body !== undefined && method !== 'GET') {
        options.body = JSON.stringify(body);
      }

      let response: Response;
      try {
        if (this.budget && !await this.budget.reserve()) {
          throw new ApiError(429, 'Boond monthly API budget is exhausted.', 'MONTHLY_BUDGET_EXHAUSTED');
        }
        this.upstreamAttempts++;
        response = await fetch(url, options);
      } finally {
        clearTimeout(timeoutId);
      }

      // Handle HTTP errors
      if (!response.ok) {
        let errorData: unknown;
        const contentType = response.headers.get('content-type');

        try {
          if (isJsonResponse(contentType)) {
            errorData = await response.json();
          } else {
            errorData = await response.text();
          }
        } catch {
          errorData = `HTTP ${response.status}`;
        }

        // Map HTTP status codes to error types
        switch (response.status) {
          case 400:
            console.error(
              'Bad request error:',
              typeof errorData === 'object' ? JSON.stringify(errorData) : errorData
            );
            throw new BadRequestError(
              typeof errorData === 'object' && errorData !== null && 'message' in errorData
                ? String((errorData as Record<string, unknown>)['message'])
                : 'Bad request'
            );

          case 401:
            console.error('Authentication error');
            throw new AuthenticationError('Invalid API credentials or authentication failed');

          case 404:
            console.error(
              'Not found error:',
              typeof errorData === 'object' ? JSON.stringify(errorData) : errorData
            );
            throw new NotFoundError('Resource not found');

          case 422:
            console.error(
              'Validation error:',
              typeof errorData === 'object' ? JSON.stringify(errorData) : errorData
            );
            throw new ValidationError(
              typeof errorData === 'object' && errorData !== null && 'message' in errorData
                ? String((errorData as Record<string, unknown>)['message'])
                : 'Validation failed'
            );

          case 500:
          case 502:
          case 503:
          case 504:
            console.error(
              'Server error:',
              typeof errorData === 'object' ? JSON.stringify(errorData) : errorData
            );
            throw new ServerError(`Server error: HTTP ${response.status}`);

          case 403: {
            const bodyText = typeof errorData === 'string' ? errorData : JSON.stringify(errorData);
            const isCloudflare = /cloudflare|attention required|just a moment/i.test(bodyText);
            const message = isCloudflare
              ? 'Forbidden by Cloudflare/WAF while reaching Boond API. Verify API host, auth mode, and endpoint permissions.'
              : 'Forbidden: insufficient permissions for this endpoint';

            throw new ApiError(403, message, isCloudflare ? 'CLOUDFLARE_BLOCK' : 'FORBIDDEN');
          }

          case 405:
            throw new ApiError(
              405,
              `Method not allowed for endpoint ${endpoint}. Verify Boond API method/path compatibility.`,
              'METHOD_NOT_ALLOWED'
            );

          default:
            console.error(
              `HTTP ${response.status} error:`,
              typeof errorData === 'object' ? JSON.stringify(errorData) : errorData
            );
            throw new ApiError(
              response.status,
              `HTTP ${response.status}: ${typeof errorData === 'string' ? errorData : 'Unknown error'}`,
              'HTTP_ERROR'
            );
        }
      }

      if (method === 'DELETE' && response.status === 204) return undefined as T;

      // Parse successful response
      const contentType = response.headers.get('content-type');
      if (!isJsonResponse(contentType)) {
        throw new ApiError(
          response.status,
          'Invalid response format: expected JSON',
          'INVALID_RESPONSE'
        );
      }

      let rawData: unknown;
      try {
        rawData = await response.json();
      } catch {
        throw new ApiError(502, 'Boond returned invalid JSON.', 'INVALID_RESPONSE');
      }
      if (raw) return rawData as T;

      if (rawData && typeof rawData === 'object' && !('id' in rawData) && 'data' in rawData &&
          (rawData.data === null || typeof rawData.data !== 'object')) {
        throw new ApiError(502, 'Boond returned an invalid resource document.', 'INVALID_RESPONSE');
      }

      // Transform JSON:API format (Boond /api/* responses) to internal SearchResponse format
      // Transform JSON:API list format: { meta: { totals: { rows } }, data: [...] }
      if (
        rawData !== null &&
        typeof rawData === 'object' &&
        !('id' in rawData) &&
        'data' in rawData &&
        Array.isArray(rawData.data) &&
        !('pagination' in rawData)
      ) {
        const jsonApi = rawData as {
          meta?: { totals?: { rows?: number } };
          data: Array<{
            id: string;
            type?: string;
            attributes?: Record<string, unknown>;
            relationships?: unknown;
          }>;
        };
        const query = new URL(url).searchParams;
        const page = positivePageValue(query.get('page'), 1);
        const limit = positivePageValue(
          query.get('maxResults') ?? query.get('limit'), jsonApi.data.length || 25
        );
        const total = jsonApi.meta?.totals?.rows ?? ((page - 1) * limit + jsonApi.data.length);
        if (!Number.isSafeInteger(total) || total < jsonApi.data.length ||
            (jsonApi.data.length === 0 && total > (page - 1) * limit)) {
          throw new ApiError(502, 'Boond returned inconsistent list pagination.', 'INVALID_RESPONSE');
        }
        const transformed = {
          data: jsonApi.data.map(item => {
            if (!item || typeof item !== 'object' || (typeof item.id !== 'string' && typeof item.id !== 'number') || String(item.id).trim() === '') {
              throw new ApiError(502, 'Boond returned a list record without an ID.', 'INVALID_RESPONSE');
            }
            return 'attributes' in item || 'relationships' in item
              ? normalizeJsonApiEntity(item)
              : applyAliases(normalizeKeys(item));
          }),
          pagination: { page, limit, total },
        };
        return transformed as T;
      }

      // Transform JSON:API single-item format: { meta: {...}, data: { id, attributes } }
      if (
        rawData !== null &&
        typeof rawData === 'object' &&
        !('id' in rawData) &&
        'data' in rawData &&
        !Array.isArray((rawData as Record<string, unknown>)['data']) &&
        typeof (rawData as Record<string, unknown>)['data'] === 'object' &&
        (rawData as Record<string, unknown>)['data'] !== null
      ) {
        const jsonApi = rawData as {
          meta?: Record<string, unknown>;
          data: {
            id: string;
            type?: string;
            attributes?: Record<string, unknown>;
            relationships?: unknown;
          };
        };
        return normalizeJsonApiEntity(jsonApi.data) as T;
      }

      return rawData as T;
    } catch (error) {
      // Re-throw API errors
      if (error instanceof ApiError) {
        throw error;
      }

      // Handle timeout errors
      if (error instanceof Error && error.name === 'AbortError') {
        throw new ApiError(0, `Request timeout after ${this.requestTimeout}ms`, 'TIMEOUT_ERROR');
      }

      // Log and wrap network errors
      if (error instanceof TypeError) {
        console.error('Network error:', error.message);
        throw new ApiError(0, `Network error: ${error.message}`, 'NETWORK_ERROR');
      }

      // Log and wrap unexpected errors
      console.error('Unexpected error:', error instanceof Error ? error.message : String(error));
      throw new ApiError(0, 'Unexpected error', 'UNEXPECTED_ERROR');
    }
  }

  /**
   * Search candidates
   */
  async searchCandidates(params: SearchParams): Promise<SearchResponse<Candidate>> {
    const query = new URLSearchParams({
      ...(params.query && { query: params.query }),
      page: String(params.page),
      limit: String(Math.min(params.limit, 100)), // Cap at 100
    });

    return this.request<SearchResponse<Candidate>>('GET', `/candidates?${query.toString()}`);
  }

  /**
   * Get candidate by ID
   */
  async getCandidate(id: string): Promise<Candidate> {
    return this.request<Candidate>('GET', `/candidates/${encodeURIComponent(id)}`);
  }

  async getCandidateInformation(id: string): Promise<Candidate> {
    return this.request<Candidate>('GET', `/candidates/${encodeURIComponent(id)}/information`);
  }

  async getCandidateDefault(): Promise<Candidate> {
    return this.request<Candidate>('GET', '/candidates/default');
  }

  /**
   * Create candidate
   */
  async createCandidate(data: CreateCandidate): Promise<Candidate> {
    return this.request<Candidate>('POST', '/candidates', data);
  }

  /**
   * Update candidate
   */
  async updateCandidate(id: string, data: UpdateCandidate): Promise<Candidate> {
    return this.request<Candidate>('PUT', `/candidates/${encodeURIComponent(id)}`, data);
  }

  /**
   * Delete candidate
   */
  async deleteCandidate(id: string): Promise<void> {
    await this.request<void>('DELETE', `/candidates/${encodeURIComponent(id)}`);
  }

  /**
   * Search companies
   */
  async searchCompanies(params: SearchParams): Promise<SearchResponse<Company>> {
    const query = new URLSearchParams({
      ...(params.query && { query: params.query }),
      page: String(params.page),
      limit: String(Math.min(params.limit, 100)), // Cap at 100
    });

    return this.request<SearchResponse<Company>>('GET', `/companies?${query.toString()}`);
  }

  /**
   * Get company by ID
   */
  async getCompany(id: string): Promise<Company> {
    const company = await this.request<Company & { creationDate?: string; updateDate?: string }>(
      'GET', `/companies/${encodeURIComponent(id)}`
    );
    return {
      ...company,
      ...(company.createdAt === undefined && typeof company.creationDate === 'string' ? { createdAt: company.creationDate } : {}),
      ...(company.updatedAt === undefined && typeof company.updateDate === 'string' ? { updatedAt: company.updateDate } : {}),
    };
  }

  async getCompanyContacts(id: string): Promise<SearchResponse<Contact>> {
    return this.request<SearchResponse<Contact>>(
      'GET',
      `/companies/${encodeURIComponent(id)}/contacts`
    );
  }

  async getCompanyDefault(): Promise<Company> {
    return this.request<Company>('GET', '/companies/default');
  }

  /**
   * Create company
   */
  async createCompany(data: CreateCompany): Promise<Company> {
    return this.request<Company>('POST', '/companies', data);
  }

  /**
   * Update company
   */
  async updateCompany(id: string, data: UpdateCompany): Promise<Company> {
    return this.request<Company>('PUT', `/companies/${encodeURIComponent(id)}`, data);
  }

  /**
   * Delete company
   */
  async deleteCompany(id: string): Promise<void> {
    await this.request<void>('DELETE', `/companies/${encodeURIComponent(id)}`);
  }

  /**
   * Search opportunities
   */
  async searchOpportunities(params: SearchParams): Promise<SearchResponse<Opportunity>> {
    const query = new URLSearchParams({
      ...(params.query && { keywords: params.query }),
      page: String(params.page),
      maxResults: String(Math.min(params.limit, 100)),
    });
    return this.request<SearchResponse<Opportunity>>('GET', `/opportunities?${query}`);
  }

  /**
   * Get opportunity by ID
   */
  async getOpportunity(id: string): Promise<Opportunity> {
    return this.request<Opportunity>('GET', `/opportunities/${encodeURIComponent(id)}`);
  }

  async getOpportunityQuotations(id: string): Promise<SearchResponse<Quotation>> {
    return this.request<SearchResponse<Quotation>>(
      'GET',
      `/opportunities/${encodeURIComponent(id)}/quotations`
    );
  }

  async getOpportunityDefault(): Promise<Opportunity> {
    return this.request<Opportunity>('GET', '/opportunities/default');
  }

  /**
   * Create opportunity
   */
  async createOpportunity(data: CreateOpportunity): Promise<Opportunity> {
    return this.request<Opportunity>('POST', '/opportunities', data);
  }

  /**
   * Update opportunity
   */
  async updateOpportunity(id: string, data: UpdateOpportunity): Promise<Opportunity> {
    return this.request<Opportunity>('PUT', `/opportunities/${encodeURIComponent(id)}`, data);
  }

  /**
   * Delete opportunity
   */
  async deleteOpportunity(id: string): Promise<void> {
    await this.request<void>('DELETE', `/opportunities/${encodeURIComponent(id)}`);
  }

  /**
   * Search quotations
   */
  async searchQuotations(params: SearchParams): Promise<SearchResponse<Quotation>> {
    const query = new URLSearchParams({
      ...(params.query && { query: params.query }),
      page: String(params.page),
      limit: String(Math.min(params.limit, 100)), // Cap at 100
    });

    return this.request<SearchResponse<Quotation>>(
      'GET',
      `/apps/quotations/quotations?${query.toString()}`
    );
  }

  /**
   * Get quotation by ID
   */
  async getQuotation(id: string): Promise<Quotation> {
    return this.request<Quotation>('GET', `/apps/quotations/quotations/${encodeURIComponent(id)}`);
  }

  /**
   * Create quotation
   */
  async createQuotation(data: CreateQuotation): Promise<Quotation> {
    return this.request<Quotation>('POST', '/quotations', data);
  }

  /**
   * Update quotation
   */
  async updateQuotation(id: string, data: UpdateQuotation): Promise<Quotation> {
    return this.request<Quotation>('PUT', `/quotations/${encodeURIComponent(id)}`, data);
  }

  /**
   * Delete quotation
   */
  async deleteQuotation(id: string): Promise<void> {
    await this.request<void>('DELETE', `/quotations/${encodeURIComponent(id)}`);
  }

  /**
   * Send quotation
   */
  async sendQuotation(id: string): Promise<Quotation> {
    return this.request<Quotation>('POST', `/quotations/${encodeURIComponent(id)}/send`);
  }

  /**
   * Search contacts
   */
  async searchContacts(params: SearchParams): Promise<SearchResponse<Contact>> {
    const query = new URLSearchParams({
      ...(params.query && { query: params.query }),
      page: String(params.page),
      limit: String(Math.min(params.limit, 100)), // Cap at 100
    });

    return this.request<SearchResponse<Contact>>('GET', `/contacts?${query.toString()}`);
  }

  /**
   * Get contact by ID
   */
  async getContact(id: string): Promise<Contact> {
    return this.request<Contact>('GET', `/contacts/${encodeURIComponent(id)}`);
  }

  /**
   * Create contact
   */
  async createContact(data: CreateContact): Promise<Contact> {
    return this.request<Contact>('POST', '/contacts', data);
  }

  /**
   * Update contact
   */
  async updateContact(id: string, data: UpdateContact): Promise<Contact> {
    return this.request<Contact>('PUT', `/contacts/${encodeURIComponent(id)}`, data);
  }

  /**
   * Delete contact
   */
  async deleteContact(id: string): Promise<void> {
    await this.request<void>('DELETE', `/contacts/${encodeURIComponent(id)}`);
  }

  /**
   * Search resources
   */
  async searchResources(params: SearchParams & {
    agencyId?: string | undefined;
    proximity?: { location: string; radiusKm: number } | undefined;
  }): Promise<SearchResponse<Resource>> {
    const limit = Math.min(params.limit, 100);
    const query = new URLSearchParams({
      ...(params.query && { keywords: params.query }),
      ...(params.proximity && { location: params.proximity.location, geoDistance: String(params.proximity.radiusKm) }),
      ...(params.agencyId && { 'perimeterAgencies[]': params.agencyId }),
      page: String(params.page),
      maxResults: String(limit),
    });
    if (params.agencyId) {
      const result = await this.request<{ meta?: { totals?: { rows?: number } }; data?: JsonApiEntity[] }>(
        'GET', `/resources?${query}`, undefined, true);
      const total = result?.meta?.totals?.rows;
      if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 ||
          !Array.isArray(result?.data) || result.data.some(row => !row?.id)) {
        throw new ApiError(502, 'Boond did not return a reliable agency roster total.', 'INVALID_RESPONSE');
      }
      const data = result.data.map(row => normalizeJsonApiEntity(row) as unknown as Resource);
      if (data.length !== Math.min(limit, Math.max(0, total - (params.page - 1) * limit)) ||
          new Set(data.map(resource => resource.id)).size !== data.length ||
          data.some(resource => resource.agencyId !== params.agencyId)) {
        throw new ApiError(502, 'Boond did not confirm the requested resource agency and page.', 'INVALID_RESPONSE');
      }
      return { data, pagination: { total, page: params.page, limit } };
    }
    const result = await this.request<SearchResponse<Resource>>('GET', `/resources?${query}`);
    return { data: result.data, pagination: { total: result.pagination.total, page: params.page, limit } };
  }

  /**
   * Get resource by ID
   */
  async getResource(id: string): Promise<Resource> {
    const resource = await this.request<Resource>('GET', `/resources/${encodeURIComponent(id)}`);

    const resourceRecord = resource as unknown as Record<string, unknown>;
    const hasEmail =
      typeof resourceRecord['email'] === 'string' || typeof resourceRecord['email1'] === 'string';
    const hasStatus =
      resourceRecord['status'] !== undefined || resourceRecord['state'] !== undefined;

    if (hasEmail && hasStatus) {
      return resource;
    }

    const fallbackEndpoints = [
      `/resources-information/${encodeURIComponent(id)}`,
      `/resourcesInformation/${encodeURIComponent(id)}`,
      `/resources/${encodeURIComponent(id)}/information`,
      `/resources/${encodeURIComponent(id)}/profile`,
    ];

    let merged = resource as unknown as Record<string, unknown>;

    for (const endpoint of fallbackEndpoints) {
      try {
        const info = await this.request<Record<string, unknown>>('GET', endpoint);
        merged = {
          ...merged,
          ...info,
        };
        if (merged['email'] || merged['email1'] || merged['status'] || merged['state']) {
          break;
        }
      } catch (error) {
        if (shouldShortCircuitFallback(error) || getApiStatusCode(error) === 429) throw error;
        continue;
      }
    }

    return merged as unknown as Resource;
  }

  async getResourceContracts(id: string): Promise<SearchResponse<Contract>> {
    return this.request<SearchResponse<Contract>>(
      'GET',
      `/resources/${encodeURIComponent(id)}/contracts`
    );
  }

  /**
   * Create resource
   */
  async createResource(data: CreateResource): Promise<Resource> {
    return this.request<Resource>('POST', '/resources', data);
  }

  /**
   * Update resource
   */
  async updateResource(id: string, data: UpdateResource): Promise<Resource> {
    return this.request<Resource>('PUT', `/resources/${encodeURIComponent(id)}`, data);
  }

  /**
   * Delete resource
   */
  async deleteResource(id: string): Promise<void> {
    await this.request<void>('DELETE', `/resources/${encodeURIComponent(id)}`);
  }

  /**
   * Search contracts
   */
  async searchContracts(params: SearchParams & { resourceId?: string | undefined }): Promise<SearchResponse<Contract>> {
    const limit = Math.min(params.limit, 100);
    const query = new URLSearchParams({
      page: String(params.page),
      maxResults: String(limit),
      ...(params.resourceId && { keywords: 'COMP' + params.resourceId }),
    });
    const result = await this.request<SearchResponse<Contract>>('GET', `/apps/contracts/contracts?${query}`);
    if (result.data.length > limit || (params.resourceId &&
        result.data.some(contract => String(contract.resourceId) !== params.resourceId))) {
      throw new ApiError(502, 'Boond did not honor the contract scope or page size.', 'INVALID_RESPONSE');
    }
    return result;
  }

  async getResourceCompensation(resourceId: string) {
    type Link = { id: string; type: string };
    const envelope = await this.request<{
      data?: { id?: string; relationships?: { contracts?: { data?: Link[] } } };
      included?: Array<Link & { attributes?: Record<string, unknown> }>;
    }>('GET', `/resources/${encodeURIComponent(resourceId)}/administrative`, undefined, true);
    const links = envelope?.data?.relationships?.contracts?.data;
    if (envelope?.data?.id !== resourceId || !Array.isArray(links) ||
        links.some(link => link?.type !== 'contract' || typeof link.id !== 'string')) {
      throw new ApiError(502, 'Boond did not confirm the requested resource contract scope.', 'INVALID_RESPONSE');
    }
    const included = new Map((envelope.included ?? [])
      .filter(record => record.type === 'contract').map(record => [record.id, record.attributes]));
    return {
      resourceId,
      contracts: links.map(link => {
        const attributes = included.get(link.id);
        const salary = attributes?.['monthlySalary'];
        const field = (name: string) => typeof attributes?.[name] === 'string' ? attributes[name] : null;
        return { id: link.id, startDate: field('startDate'), endDate: field('endDate'),
          monthlySalary: typeof salary === 'number' && Number.isFinite(salary) ? salary : null };
      }),
    };
  }

  /**
   * Get contract by ID
   */
  async getContract(id: string): Promise<Contract> {
    return this.request<Contract>('GET', `/contracts/${encodeURIComponent(id)}`);
  }

  /**
   * Create contract
   */
  async createContract(data: CreateContract): Promise<Contract> {
    return this.request<Contract>('POST', '/contracts', data);
  }

  /**
   * Update contract
   */
  async updateContract(id: string, data: UpdateContract): Promise<Contract> {
    return this.request<Contract>('PUT', `/contracts/${encodeURIComponent(id)}`, data);
  }

  /**
   * Delete contract
   */
  async deleteContract(id: string): Promise<void> {
    await this.request<void>('DELETE', `/contracts/${encodeURIComponent(id)}`);
  }

  /**
   * Search projects
   */
  async searchProjects(params: SearchProjects): Promise<SearchResponse<Project>> {
    const query = new URLSearchParams({
      ...(params.query && { query: params.query }),
      ...(params.status && { status: params.status }),
      ...(params.companyId && { companyId: params.companyId }),
      page: String(params.page),
      limit: String(Math.min(params.limit, 100)), // Cap at 100
    });

    return this.request<SearchResponse<Project>>('GET', `/projects?${query.toString()}`);
  }

  /**
   * Get project by ID
   */
  async getProject(id: string): Promise<Project> {
    return this.request<Project>('GET', `/projects/${encodeURIComponent(id)}`);
  }

  async getProjectDeliveries(id: string): Promise<SearchResponse<Delivery>> {
    return this.request<SearchResponse<Delivery>>(
      'GET',
      `/projects/${encodeURIComponent(id)}/deliveries`
    );
  }

  async getProjectDefault(): Promise<Project> {
    return this.request<Project>('GET', '/projects/default');
  }

  /**
   * Create project
   */
  async createProject(data: CreateProject): Promise<Project> {
    return this.request<Project>('POST', '/projects', data);
  }

  /**
   * Update project
   */
  async updateProject(id: string, data: UpdateProject): Promise<Project> {
    return this.request<Project>('PUT', `/projects/${encodeURIComponent(id)}`, data);
  }

  /**
   * Delete project
   */
  async deleteProject(id: string): Promise<void> {
    await this.request<void>('DELETE', `/projects/${encodeURIComponent(id)}`);
  }

  /**
   * Search time reports
   */
  async searchTimeReports(params: SearchTimeReports): Promise<SearchResponse<TimeReport>> {
    const currentMonth = toYearMonth(new Date().toISOString());
    const startMonth =
      params.startMonth || (params.startDate ? toYearMonth(params.startDate) : currentMonth);
    const endMonth = params.endMonth || (params.endDate ? toYearMonth(params.endDate) : startMonth);

    if (startMonth > endMonth) throw new ValidationError('Start month must be on or before end month.');
    if (params.status === 'draft') throw new ValidationError('Boond does not expose a draft timesheet search filter.');
    const states = { submitted: 'waitingForValidation', approved: 'validated', rejected: 'rejected' } as const;
    const query = new URLSearchParams({
      ...(params.resourceId && { keywords: 'COMP' + params.resourceId }),
      startMonth,
      endMonth,
      ...(params.status && { 'validationStates[]': states[params.status] }),
      page: String(params.page),
      maxResults: String(Math.min(params.limit, 100)),
    });

    try {
      const result = await this.request<SearchResponse<TimeReport>>(
        'GET',
        `/times-reports?${query.toString()}`
      );
      if (result.data.length > Math.min(params.limit, 100) || result.data.some(row =>
          (row.term && (row.term < startMonth || row.term > endMonth)) ||
          (params.resourceId && row.resourceId !== params.resourceId))) {
        throw new ApiError(502, 'Boond did not honor the timesheet scope or page size.', 'INVALID_RESPONSE');
      }
      return result;
    } catch (error) {
      const statusCode = getApiStatusCode(error);
      if (statusCode === 404 || statusCode === 405 || statusCode === 422) {
        return this.request<SearchResponse<TimeReport>>('GET', `/time-reports?${query.toString()}`);
      }
      throw error;
    }
  }

  /**
   * Get time report by ID
   */
  async getTimeReport(id: string): Promise<TimeReport> {
    try {
      return await this.request<TimeReport>('GET', `/times-reports/${encodeURIComponent(id)}`);
    } catch (error) {
      const statusCode = getApiStatusCode(error);
      if (statusCode === 404 || statusCode === 405) {
        return this.request<TimeReport>('GET', `/time-reports/${encodeURIComponent(id)}`);
      }
      throw error;
    }
  }

  /**
   * Create time report
   */
  async createTimeReport(data: CreateTimeReport): Promise<TimeReport> {
    try {
      return await this.request<TimeReport>('POST', '/times-reports', data);
    } catch (error) {
      const statusCode = getApiStatusCode(error);
      if (statusCode === 404 || statusCode === 405) {
        return this.request<TimeReport>('POST', '/time-reports', data);
      }
      throw error;
    }
  }

  /**
   * Update time report
   */
  async updateTimeReport(id: string, data: UpdateTimeReport): Promise<TimeReport> {
    return this.request<TimeReport>('PUT', `/time-reports/${encodeURIComponent(id)}`, data);
  }

  /**
   * Search absences
   */
  async searchAbsences(params: SearchAbsences): Promise<SearchResponse<Absence>> {
    const query = new URLSearchParams({
      ...(params.resourceId && { resourceId: params.resourceId }),
      ...(params.startDate && { startDate: params.startDate }),
      ...(params.endDate && { endDate: params.endDate }),
      ...(params.status && { status: params.status }),
      ...(params.type && { type: params.type }),
      page: String(params.page),
      limit: String(Math.min(params.limit, 100)), // Cap at 100
    });

    return this.request<SearchResponse<Absence>>('GET', `/absences?${query.toString()}`);
  }

  /**
   * Get absence by ID
   */
  async getAbsence(id: string): Promise<Absence> {
    return this.request<Absence>('GET', `/absences/${encodeURIComponent(id)}`);
  }

  /**
   * Create absence
   */
  async createAbsence(data: CreateAbsence): Promise<Absence> {
    return this.request<Absence>('POST', '/absences', data);
  }

  /**
   * Update absence
   */
  async updateAbsence(id: string, data: UpdateAbsence): Promise<Absence> {
    return this.request<Absence>('PUT', `/absences/${encodeURIComponent(id)}`, data);
  }

  // ============================================================================
  // PROJECTS DOMAIN
  // ============================================================================

  /**
   * Search deliveries
   */
  async searchDeliveries(params: SearchParams): Promise<SearchResponse<Delivery>> {
    const query = new URLSearchParams({
      ...(params.query && { query: params.query }),
      ...(params.query && { keywords: params.query }),
      page: String(params.page),
      limit: String(Math.min(params.limit, 100)),
    });

    const listEndpoints: Array<{
      method: 'GET' | 'POST';
      path: string;
      body?: Record<string, unknown>;
    }> = [
      { method: 'GET', path: `/deliveries-groupments?${query.toString()}` },
      { method: 'GET', path: `/deliveries?${query.toString()}` },
      { method: 'GET', path: `/deliveries/search?${query.toString()}` },
      {
        method: 'POST',
        path: '/deliveries/search',
        body: {
          ...(params.query ? { query: params.query } : {}),
          ...(params.query ? { keywords: params.query } : {}),
          page: params.page,
          limit: Math.min(params.limit, 100),
        },
      },
    ];

    let lastError: unknown;
    for (const endpoint of listEndpoints) {
      try {
        return await this.request<SearchResponse<Delivery>>(
          endpoint.method,
          endpoint.path,
          endpoint.body
        );
      } catch (error) {
        const statusCode = getApiStatusCode(error);
        if (statusCode !== 404 && statusCode !== 405) {
          throw error;
        }
        lastError = error;
      }
    }

    throw lastError;
  }

  /**
   * Get delivery by ID
   */
  async getDelivery(id: string): Promise<Delivery> {
    return this.request<Delivery>('GET', `/deliveries/${encodeURIComponent(id)}`);
  }

  /**
   * Create delivery
   */
  async createDelivery(data: CreateDelivery): Promise<Delivery> {
    return this.request<Delivery>('POST', '/deliveries', data);
  }

  /**
   * Update delivery
   */
  async updateDelivery(id: string, data: UpdateDelivery): Promise<Delivery> {
    return this.request<Delivery>('PUT', `/deliveries/${encodeURIComponent(id)}`, data);
  }

  /**
   * Send delivery
   */
  async sendDelivery(id: string): Promise<Delivery> {
    return this.request<Delivery>('POST', `/deliveries/${encodeURIComponent(id)}/send`);
  }

  /**
   * Search actions
   */
  async searchActions(params: SearchActions): Promise<SearchResponse<Action>> {
    const { managerId, assignedTo, startDate, endDate, projectId, status, priority, actionTypeName } = params;
    if (status || priority) throw new ValidationError('Boond action search does not support status or priority.');
    if (managerId && assignedTo && managerId !== assignedTo) throw new ValidationError('Use one manager ID.');
    if (projectId && params.query) throw new ValidationError('Choose either projectId or keywords.');
    if ((startDate || endDate || params.period) && (!startDate || !endDate || startDate > endDate))
      throw new ValidationError('Provide a startDate on or before endDate.');
    if (params.actionTypes && actionTypeName) throw new ValidationError('Choose either actionTypeName or actionTypes.');

    const manager = managerId ?? assignedTo;
    const period = params.period ?? 'started';
    const typeIds = actionTypeName
      ? [await this.resolveActionType(actionTypeName, params.language)]
      : [...new Set(params.actionTypes)];
    const page = params.countOnly ? 1 : params.page;
    const limit = params.countOnly ? 1 : Math.min(params.limit, 100);
    const query = new URLSearchParams({ page: String(page), maxResults: String(limit) });
    const keywords = projectId ? 'PRJ' + projectId : params.query;
    if (keywords) query.set('keywords', keywords);
    if (manager) query.append('perimeterManagers[]', manager);
    if (startDate && endDate) {
      query.set('period', period);
      query.set('startDate', startDate);
      query.set('endDate', endDate + ' 23:59:59');
    }
    for (const typeId of typeIds) query.append('actionTypes[]', String(typeId));

    const result = await this.request<{ meta?: { totals?: { rows?: number } }; data?: JsonApiEntity[] }>(
      'GET', '/actions?' + query.toString(), undefined, true
    );
    const total = result?.meta?.totals?.rows;
    if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 || !Array.isArray(result?.data))
      throw new ApiError(502, 'Boond returned no reliable action total.', 'INVALID_RESPONSE');
    const data = result.data.map(row => normalizeJsonApiEntity(row) as unknown as Action);
    const periodField = { started: 'startDate', created: 'creationDate', updated: 'updateDate' } as const;
    const valid = data.every(action => {
      const date = action[periodField[period]]?.slice(0, 10) ?? '';
      return !!action.id &&
        (!manager || action.mainManagerId === manager) &&
        (!projectId || action.dependsOnId === projectId) &&
        (!typeIds.length || (action.typeOf !== undefined && typeIds.includes(action.typeOf))) &&
        (!startDate || !endDate || (date >= startDate && date <= endDate));
    });
    const expected = Math.min(limit, Math.max(0, total - (page - 1) * limit));
    if (!valid || data.length !== expected || new Set(data.map(action => action.id)).size !== data.length)
      throw new ApiError(502, 'Boond did not return the requested action filters and page consistently.', 'INVALID_RESPONSE');

    return { data: params.countOnly ? [] : data, pagination: { page, limit, total } };
  }

  private async resolveActionType(name: string, language: 'fr' | 'en' | 'es' = 'en'): Promise<number> {
    const { data } = await this.getDictionary({ language });
    const categories = data.setting['action'];
    if (!categories || typeof categories !== 'object')
      throw new ApiError(502, 'Boond returned no action type dictionary.', 'INVALID_RESPONSE');

    const normalize = (label: string) => label.normalize('NFD').replace(/\p{M}/gu, '')
      .toLowerCase().replace(/\s*\([^()]*\)\s*$/, '').trim();
    const requested = normalize(name);
    const ids = new Set<number>();
    for (const group of Object.values(categories)) {
      if (!Array.isArray(group)) continue;
      for (const entry of group) {
        if (Number.isSafeInteger(entry?.id) && typeof entry.value === 'string' && normalize(entry.value) === requested) {
          ids.add(entry.id);
        }
      }
    }
    if (ids.size !== 1)
      throw new ValidationError('The action type label is unknown or ambiguous. Use boond_dictionary_get with category action, then specify actionTypes.');
    return [...ids][0]!;
  }

  /**
   * Get action by ID
   */
  async getAction(id: string): Promise<Action> {
    return this.request<Action>('GET', `/actions/${encodeURIComponent(id)}`);
  }

  /**
   * Create action
   */
  async createAction(data: CreateAction): Promise<Action> {
    return this.request<Action>('POST', '/actions', data);
  }

  /**
   * Update action
   */
  async updateAction(id: string, data: UpdateAction): Promise<Action> {
    return this.request<Action>('PUT', `/actions/${encodeURIComponent(id)}`, data);
  }

  /**
   * Delete action
   */
  async deleteAction(id: string): Promise<void> {
    await this.request<void>('DELETE', `/actions/${encodeURIComponent(id)}`);
  }

  // ============================================================================
  // FINANCE DOMAIN
  // ============================================================================

  /**
   * Search invoices
   */
  async searchInvoices(params: SearchInvoices): Promise<SearchResponse<InvoiceRead>> {
    const { startDate, endDate, agencyId, creditNote, page, limit } = params;
    const period = params.period ?? 'issued';
    const hasDates = startDate !== undefined && endDate !== undefined;
    if ((startDate || endDate || params.period) && (!hasDates || startDate > endDate))
      throw new ValidationError('Provide a startDate on or before endDate.');
    if (agencyId) await this.billingAgency(agencyId);

    const query = new URLSearchParams();
    if (params.query) query.set('keywords', params.query);
    if (agencyId) query.set('perimeterAgencies[]', agencyId);
    if (creditNote !== undefined) query.set('creditNote', String(creditNote));
    if (hasDates && period === 'issued')
      return this.searchByInvoiceDate(query, params, startDate, endDate);
    if (hasDates) {
      query.set('period', period === 'servicePeriod' ? 'period' : period);
      query.set('startDate', startDate);
      query.set('endDate', endDate + ' 23:59:59');
    }

    const result = await this.invoicePage(query, page, limit);
    if (!result.data.every(invoice =>
      (!agencyId || invoice.agencyId === agencyId) &&
      (creditNote === undefined || invoice.creditNote === creditNote) &&
      (!hasDates || (period === 'created'
        ? Boolean(invoice.createdAt && invoice.createdAt.slice(0, 10) >= startDate && invoice.createdAt.slice(0, 10) <= endDate)
        : Boolean(invoice.serviceStartDate && invoice.serviceEndDate &&
          invoice.serviceStartDate.slice(0, 10) <= endDate && invoice.serviceEndDate.slice(0, 10) >= startDate)))))
      throw new ApiError(502, 'Boond did not return the requested invoice filters consistently.', 'INVALID_RESPONSE');
    return result;
  }

  private async invoicePage(filters: URLSearchParams, page: number, limit: number) {
    const query = new URLSearchParams(filters);
    query.set('page', String(page));
    query.set('maxResults', String(limit));
    const response = await this.request<InvoiceDocument<InvoiceEntity[]>>(
      'GET', '/invoices?' + query, undefined, true
    );
    const total = response.meta?.totals?.rows;
    if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 ||
      !Array.isArray(response.data) || response.data.length !== Math.min(limit, Math.max(0, total - (page - 1) * limit)) ||
      response.data.some(row => !row.id) || new Set(response.data.map(row => row.id)).size !== response.data.length)
      throw new ApiError(502, 'Boond returned inconsistent invoice pagination.', 'INVALID_RESPONSE');
    return { data: response.data.map(invoiceReader(response.included)), pagination: { page, limit, total } };
  }

  private async searchByInvoiceDate(
    query: URLSearchParams, { page, limit, agencyId, creditNote }: SearchInvoices, startDate: string, endDate: string
  ): Promise<SearchResponse<InvoiceRead>> {
    // The invoice list has no issue-date filter. Locate each boundary in the date-sorted
    // pages, then slice the exact matching range without scanning the full invoice history.
    const pageSize = 100;
    query.set('sort', 'date');
    query.set('order', 'asc');
    const first = await this.invoicePage(query, 1, pageSize);
    const count = first.pagination.total;
    const pages = new Map<number, Promise<InvoiceRead[]>>();
    const dates = new Map<number, { first: string; last: string }>();
    const loadPage = (index: number) => {
      const cached = pages.get(index);
      if (cached) return cached;
      const response = index === 0 ? Promise.resolve(first) : this.invoicePage(query, index + 1, pageSize);
      const result = response.then(result => {
        let previous = '';
        const valid = result.data.every(invoice => {
          const date = invoice.issuedAt ?? '';
          const matches = /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= previous &&
            (!agencyId || invoice.agencyId === agencyId) &&
            (creditNote === undefined || invoice.creditNote === creditNote);
          previous = date;
          return matches;
        });
        const firstDate = result.data[0]?.issuedAt;
        if (result.pagination.total !== count || !valid || !firstDate ||
          [...dates].some(([otherIndex, range]) => otherIndex < index ? range.last > firstDate : range.first < previous))
          throw new ApiError(502, 'Boond did not return a consistent invoice-date order and scope.', 'INVALID_RESPONSE');
        dates.set(index, { first: firstDate, last: previous });
        return result.data;
      });
      pages.set(index, result);
      return result;
    };
    const boundary = async (belongsAfter: (date: string) => boolean) => {
      let low = 0;
      let high = Math.ceil(count / pageSize);
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        const rows = await loadPage(middle);
        if (belongsAfter(rows.at(-1)!.issuedAt!)) high = middle;
        else low = middle + 1;
      }
      if (low * pageSize >= count) return count;
      const rows = await loadPage(low);
      return low * pageSize + rows.findIndex(row => belongsAfter(row.issuedAt!));
    };
    const [start, end] = await Promise.all([
      boundary(date => date >= startDate), boundary(date => date > endDate),
    ]);
    const total = end - start;
    const offset = start + (page - 1) * limit;
    const pageEnd = Math.min(end, offset + limit);
    if (offset >= pageEnd) return { data: [], pagination: { page, limit, total } };
    const firstPage = Math.floor(offset / pageSize);
    const lastPage = Math.floor((pageEnd - 1) / pageSize);
    const data = (await Promise.all(firstPage === lastPage ? [loadPage(firstPage)] : [loadPage(firstPage), loadPage(lastPage)]))
      .flat().slice(offset % pageSize, offset % pageSize + pageEnd - offset);
    if (new Set(data.map(row => row.id)).size !== data.length ||
      data.some(row => row.issuedAt! < startDate || row.issuedAt! > endDate))
      throw new ApiError(502, 'Boond did not return the requested invoice-date page consistently.', 'INVALID_RESPONSE');
    return { data, pagination: { page, limit, total } };
  }

  async getInvoice(id: string): Promise<InvoiceRead> {
    const response = await this.request<InvoiceDocument<InvoiceEntity>>(
      'GET', `/invoices/${encodeURIComponent(id)}/information`, undefined, true
    );
    if (response.data?.id !== id)
      throw new ApiError(502, 'Boond returned no matching invoice information.', 'INVALID_RESPONSE');
    return invoiceReader(response.included)(response.data);
  }

  private async billingAgency(id: string) {
    const agency = await this.getAgency(id);
    if (agency.id !== id || !agency.name)
      throw new ApiError(502, 'Boond did not confirm the requested agency.', 'INVALID_RESPONSE');
    return { id: agency.id, name: agency.name };
  }

  async getBillingReport({ startDate, endDate, agencyIds }: BillingReportInput) {
    if (startDate > endDate) throw new ValidationError('Provide a startDate on or before endDate.');
    const agencies = await Promise.all([...new Set(agencyIds)].map(id => this.billingAgency(id)));
    const report = async (agency: { id: string; name: string } | null) => {
      const query = new URLSearchParams({
        reportingType: 'realData', reportingCategory: 'globalSynthesis',
        period: 'onePeriod', startDate, endDate,
      });
      const indicators = Object.values(billingIndicators);
      for (const indicator of indicators) query.append('scorecards[]', indicator);
      if (agency) query.append('perimeterAgencies[]', agency.id);
      const response = await this.request<BillingDocument>('GET', '/reporting-synthesis?' + query, undefined, true);
      const dates = response.meta?.dates;
      const rows = response.data;
      if (!Array.isArray(rows) || rows.length !== indicators.length ||
        dates?.startDate !== startDate || dates.endDate !== endDate)
        throw new ApiError(502, 'Boond did not return both billing indicators for the requested period.', 'INVALID_RESPONSE');
      const value = (indicator: string) => {
        const matches = rows.filter(({ attributes }) =>
          attributes?.scorecard?.reference === indicator && attributes.scorecard.category === 'globalSynthesis' &&
          attributes.startDate === startDate && attributes.endDate === endDate);
        const amount = matches[0]?.attributes?.value;
        if (matches.length === 1 && (amount === '' || amount === null)) return null;
        if (matches.length !== 1 || typeof amount !== 'number' &&
          (typeof amount !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(amount)) || !Number.isFinite(Number(amount)))
          throw new ApiError(502, 'Boond returned an invalid billing indicator.', 'INVALID_RESPONSE');
        return Number(amount);
      };
      return {
        agency,
        invoicedTurnover: value(billingIndicators.invoicedTurnover),
        grossContributiveMargin: value(billingIndicators.grossContributiveMargin),
      };
    };
    const [overall, ...byAgency] = await Promise.all([report(null), ...agencies.map(report)]);
    return { startDate, endDate, basis: 'invoiceDate', indicators: billingIndicators, overall, byAgency };
  }

  async getInvoiceDefault(): Promise<Invoice> {
    return this.request<Invoice>('GET', '/invoices/default');
  }

  /**
   * Create invoice
   */
  async createInvoice(data: CreateInvoice): Promise<Invoice> {
    return this.request<Invoice>('POST', '/invoices', data);
  }

  /**
   * Update invoice
   */
  async updateInvoice(id: string, data: UpdateInvoice): Promise<Invoice> {
    return this.request<Invoice>('PUT', `/invoices/${encodeURIComponent(id)}`, data);
  }

  /**
   * Delete invoice
   */
  async deleteInvoice(id: string): Promise<void> {
    await this.request<void>('DELETE', `/invoices/${encodeURIComponent(id)}`);
  }

  /**
   * Search purchases
   */
  async searchPurchases(params: SearchParams): Promise<SearchResponse<Purchase>> {
    const query = new URLSearchParams({
      ...(params.query && { query: params.query }),
      page: String(params.page),
      limit: String(Math.min(params.limit, 100)),
    });

    return this.request<SearchResponse<Purchase>>('GET', `/purchases?${query.toString()}`);
  }

  /**
   * Get purchase by ID
   */
  async getPurchase(id: string): Promise<Purchase> {
    return this.request<Purchase>('GET', `/purchases/${encodeURIComponent(id)}`);
  }

  /**
   * Create purchase
   */
  async createPurchase(data: CreatePurchase): Promise<Purchase> {
    return this.request<Purchase>('POST', '/purchases', data);
  }

  /**
   * Update purchase
   */
  async updatePurchase(id: string, data: UpdatePurchase): Promise<Purchase> {
    return this.request<Purchase>('PUT', `/purchases/${encodeURIComponent(id)}`, data);
  }

  /**
   * Delete purchase
   */
  async deletePurchase(id: string): Promise<void> {
    await this.request<void>('DELETE', `/purchases/${encodeURIComponent(id)}`);
  }

  /**
   * Search orders
   */
  async searchOrders(params: SearchParams): Promise<SearchResponse<Order>> {
    const query = new URLSearchParams({
      ...(params.query && { query: params.query }),
      page: String(params.page),
      limit: String(Math.min(params.limit, 100)),
    });

    return this.request<SearchResponse<Order>>('GET', `/orders?${query.toString()}`);
  }

  /**
   * Get order by ID
   */
  async getOrder(id: string): Promise<Order> {
    return this.request<Order>('GET', `/orders/${encodeURIComponent(id)}`);
  }

  /**
   * Create order
   */
  async createOrder(data: CreateOrder): Promise<Order> {
    return this.request<Order>('POST', '/orders', data);
  }

  /**
   * Update order
   */
  async updateOrder(id: string, data: UpdateOrder): Promise<Order> {
    return this.request<Order>('PUT', `/orders/${encodeURIComponent(id)}`, data);
  }

  /**
   * Search banking accounts
   */
  async searchBankingAccounts(): Promise<SearchResponse<BankingAccount>> {
    return this.request<SearchResponse<BankingAccount>>('GET', '/banking-accounts');
  }

  /**
   * Get banking account by ID
   */
  async getBankingAccount(id: string): Promise<BankingAccount> {
    const accounts = await this.searchBankingAccounts();
    const account = accounts.data.find(row => String(row.id) === id);
    if (!account) throw new NotFoundError('Banking account is outside the visible account list.');
    return account;
  }

  async searchBankingTransactions(
    accountId: string,
    params: SearchParams,
  ): Promise<SearchResponse<BankingTransaction>> {
    const size = Math.min(params.limit, 100);
    const query = new URLSearchParams({
      'bankingAccounts[]': accountId,
      ...(params.query && { keywords: params.query }),
      page: String(params.page),
      maxResults: String(size),
      sort: 'date',
      order: 'desc',
    });
    const result = await this.request<SearchResponse<BankingTransaction>>('GET', `/banking-transactions?${query}`);
    if (result.data.length > size || result.data.some(row => String(row.accountId) !== accountId)) {
      throw new ApiError(502, 'Boond did not honor the banking account or page size.', 'INVALID_RESPONSE');
    }
    return result;
  }

  async getAbsenceBalances(resourceId: string) {
    const response = await this.request<SearchResponse<Record<string, unknown>>>(
      'GET', `/resources/${encodeURIComponent(resourceId)}/absences-accounts`);
    if (!Array.isArray(response.data)) {
      throw new ApiError(502, 'Boond returned no usable absence account list.', 'INVALID_RESPONSE');
    }
    return response.data.map(row => {
      const number = (key: string) => typeof row[key] === 'number' && Number.isFinite(row[key]) ? row[key] as number : null;
      const string = (key: string) => typeof row[key] === 'string' ? row[key] as string : null;
      const unit = row['workUnitType'];
      return {
        id: string('id'), year: number('year'), period: string('period'),
        type: unit && typeof unit === 'object' && 'name' in unit && typeof unit.name === 'string' ? unit.name : null,
        acquired: number('amountAcquired'), used: number('amountAcquiredUsed'),
        remainingAfterUsed: number('deltaAcquiredUsed'), remainingAfterAsked: number('deltaAcquiredAsked'),
        quotaExists: typeof row['isQuotaExists'] === 'boolean' ? row['isQuotaExists'] : null,
      };
    });
  }

  // ============================================================================
  // TIME DOMAIN
  // ============================================================================

  /**
   * Search expense reports
   */
  async searchExpenseReports(params: SearchExpenseReports): Promise<SearchResponse<ExpenseReport>> {
    const currentMonth = toYearMonth(new Date().toISOString());
    const startMonth =
      params.startMonth || (params.startDate ? toYearMonth(params.startDate) : currentMonth);
    const endMonth = params.endMonth || (params.endDate ? toYearMonth(params.endDate) : startMonth);

    const today = new Date();
    const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))
      .toISOString()
      .slice(0, 10);
    const monthEnd = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0))
      .toISOString()
      .slice(0, 10);

    const startDate = params.startDate || monthStart;
    const endDate = params.endDate || monthEnd;

    const queryBase = {
      ...(params.query && { query: params.query }),
      startMonth,
      endMonth,
      startDate,
      endDate,
      dateFrom: startDate,
      dateTo: endDate,
      page: String(params.page),
      limit: String(Math.min(params.limit, 100)),
    };

    const query = new URLSearchParams(queryBase);
    const bodyPayload = {
      ...(params.query ? { query: params.query } : {}),
      startMonth,
      endMonth,
      startDate,
      endDate,
      dateFrom: startDate,
      dateTo: endDate,
      page: params.page,
      limit: Math.min(params.limit, 100),
    };

    const attempts: Array<{
      method: 'GET' | 'POST';
      path: string;
      body?: Record<string, unknown>;
    }> = [
      { method: 'GET', path: `/expenses-reports?${query.toString()}` },
      { method: 'GET', path: `/expense-reports?${query.toString()}` },
      { method: 'GET', path: `/expenses-reports/search?${query.toString()}` },
      { method: 'POST', path: '/expenses-reports/search', body: bodyPayload },
      { method: 'GET', path: `/expense-reports/search?${query.toString()}` },
      { method: 'POST', path: '/expense-reports/search', body: bodyPayload },
    ];

    let lastError: unknown;
    for (const attempt of attempts) {
      try {
        return await this.request<SearchResponse<ExpenseReport>>(
          attempt.method,
          attempt.path,
          attempt.body
        );
      } catch (error) {
        const statusCode = getApiStatusCode(error);
        if (shouldShortCircuitFallback(error)) {
          throw error;
        }
        if (statusCode === 403 || statusCode === 404 || statusCode === 405 || statusCode === 422) {
          lastError = error;
          continue;
        }
        throw error;
      }
    }

    if (lastError) {
      throw new ApiError(
        getApiStatusCode(lastError) ?? 403,
        'All expense report search endpoints returned 403/404/405. This endpoint may require specific permissions or may be unavailable in your Boond instance.',
        'EXPENSE_SEARCH_UNAVAILABLE'
      );
    }

    throw lastError;
  }

  /**
   * Get expense report by ID
   */
  async getExpenseReport(id: string): Promise<ExpenseReport> {
    try {
      return await this.request<ExpenseReport>(
        'GET',
        `/expenses-reports/${encodeURIComponent(id)}`
      );
    } catch (error) {
      const statusCode = getApiStatusCode(error);
      if (statusCode === 404 || statusCode === 405) {
        return this.request<ExpenseReport>('GET', `/expense-reports/${encodeURIComponent(id)}`);
      }
      throw error;
    }
  }

  /**
   * Create expense report
   */
  async createExpenseReport(data: CreateExpenseReport): Promise<ExpenseReport> {
    try {
      return await this.request<ExpenseReport>('POST', '/expenses-reports', data);
    } catch (error) {
      const statusCode = getApiStatusCode(error);
      if (statusCode === 404 || statusCode === 405) {
        return this.request<ExpenseReport>('POST', '/expense-reports', data);
      }
      throw error;
    }
  }

  /**
   * Update expense report
   */
  async updateExpenseReport(id: string, data: UpdateExpenseReport): Promise<ExpenseReport> {
    return this.request<ExpenseReport>('PUT', `/expense-reports/${encodeURIComponent(id)}`, data);
  }

  /**
   * Certify expense report
   */
  async certifyExpenseReport(id: string): Promise<ExpenseReport> {
    return this.request<ExpenseReport>(
      'POST',
      `/expense-reports/${encodeURIComponent(id)}/certify`
    );
  }

  /**
   * Reject expense report
   */
  async rejectExpenseReport(id: string, reason: string): Promise<ExpenseReport> {
    return this.request<ExpenseReport>(
      'POST',
      `/expense-reports/${encodeURIComponent(id)}/reject`,
      { reason }
    );
  }

  // ============================================================================
  // ADMIN DOMAIN
  // ============================================================================

  /**
   * Search agencies
   */
  async searchAgencies(params: SearchParams): Promise<SearchResponse<Agency>> {
    const query = new URLSearchParams({
      ...(params.query && { query: params.query }),
      page: String(params.page),
      limit: String(Math.min(params.limit, 100)),
    });

    return this.request<SearchResponse<Agency>>('GET', `/agencies?${query.toString()}`);
  }

  /**
   * Get agency by ID
   */
  async getAgency(id: string): Promise<Agency> {
    return this.request<Agency>('GET', `/agencies/${encodeURIComponent(id)}`);
  }

  /**
   * Create agency
   */
  async createAgency(data: CreateAgency): Promise<Agency> {
    return this.request<Agency>('POST', '/agencies', data);
  }

  /**
   * Update agency
   */
  async updateAgency(id: string, data: UpdateAgency): Promise<Agency> {
    return this.request<Agency>('PUT', `/agencies/${encodeURIComponent(id)}`, data);
  }

  /**
   * Search business units
   */
  async searchBusinessUnits(params: SearchParams): Promise<SearchResponse<BusinessUnit>> {
    const query = new URLSearchParams({
      ...(params.query && { query: params.query }),
      page: String(params.page),
      limit: String(Math.min(params.limit, 100)),
    });

    return this.request<SearchResponse<BusinessUnit>>('GET', `/business-units?${query.toString()}`);
  }

  /**
   * Get business unit by ID
   */
  async getBusinessUnit(id: string): Promise<BusinessUnit> {
    return this.request<BusinessUnit>('GET', `/business-units/${encodeURIComponent(id)}`);
  }

  /**
   * Create business unit
   */
  async createBusinessUnit(data: CreateBusinessUnit): Promise<BusinessUnit> {
    return this.request<BusinessUnit>('POST', '/business-units', data);
  }

  /**
   * Update business unit
   */
  async updateBusinessUnit(id: string, data: UpdateBusinessUnit): Promise<BusinessUnit> {
    return this.request<BusinessUnit>('PUT', `/business-units/${encodeURIComponent(id)}`, data);
  }

  /**
   * Search accounts
   */
  async searchAccounts(params: SearchParams): Promise<SearchResponse<Account>> {
    const query = new URLSearchParams({
      ...(params.query && { query: params.query }),
      page: String(params.page),
      limit: String(Math.min(params.limit, 100)),
    });

    return this.request<SearchResponse<Account>>('GET', `/accounts?${query.toString()}`);
  }

  /**
   * Get account by ID
   */
  async getAccount(id: string): Promise<Account> {
    return this.request<Account>('GET', `/accounts/${encodeURIComponent(id)}`);
  }

  /**
   * Create account
   */
  async createAccount(data: CreateAccount): Promise<Account> {
    return this.request<Account>('POST', '/accounts', data);
  }

  /**
   * Update account
   */
  async updateAccount(id: string, data: UpdateAccount): Promise<Account> {
    return this.request<Account>('PUT', `/accounts/${encodeURIComponent(id)}`, data);
  }

  // ============================================================================
  // DOCUMENTS DOMAIN
  // ============================================================================

  /**
   * Search documents
   */
  async getDocumentsByIds(ids: readonly string[]): Promise<Document[]> {
    const query = new URLSearchParams();
    for (const id of ids) query.append('documents[]', id);
    const result = await this.request<SearchResponse<Document>>('GET', `/documents/viewer?${query}`);
    if (!Array.isArray(result.data) || result.data.some(item => !ids.includes(item.id))) {
      throw new ApiError(502, 'Boond returned documents outside the requested IDs.', 'INVALID_RESPONSE');
    }
    return result.data;
  }

  async searchDocuments(params: SearchParams): Promise<SearchResponse<Document>> {
    if (this.cacheReads && Date.now() < this.documentsUnavailableUntil) {
      throw new ApiError(404, 'Document search failed: no compatible documents search endpoint responded successfully.', 'DOCUMENT_SEARCH_UNAVAILABLE');
    }
    const query = new URLSearchParams({
      ...(params.query && { query: params.query }),
      page: String(params.page),
      limit: String(Math.min(params.limit, 100)),
    });

    const bodyPayload = {
      ...(params.query ? { query: params.query } : {}),
      page: params.page,
      limit: Math.min(params.limit, 100),
    };

    const attempts: Array<{
      method: 'GET' | 'POST';
      path: string;
      body?: Record<string, unknown>;
    }> = [
      { method: 'GET', path: `/documents?${query.toString()}` },
      { method: 'GET', path: `/documents/search?${query.toString()}` },
      { method: 'POST', path: '/documents/search', body: bodyPayload },
      { method: 'GET', path: `/documents/list?${query.toString()}` },
      { method: 'POST', path: '/documents/list', body: bodyPayload },
    ];

    let lastError: unknown;
    for (const attempt of attempts) {
      try {
        return await this.request<SearchResponse<Document>>(
          attempt.method,
          attempt.path,
          attempt.body
        );
      } catch (error) {
        const statusCode = getApiStatusCode(error);
        if (statusCode === 422) {
          throw new ApiError(
            422,
            `Document search validation failed on ${attempt.method} ${attempt.path}: this Boond instance rejected the search request format.`,
            'DOCUMENT_SEARCH_VALIDATION_ERROR'
          );
        }

        if (shouldShortCircuitFallback(error)) {
          throw error;
        }

        if (statusCode === 403 || statusCode === 404 || statusCode === 405) {
          lastError = error;
          continue;
        }
        throw error;
      }
    }

    if (lastError) {
      if (this.cacheReads) this.documentsUnavailableUntil = Date.now() + 60 * 60 * 1000;
      throw new ApiError(
        getApiStatusCode(lastError) ?? 403,
        'Document search failed: no compatible documents search endpoint responded successfully (tried GET /documents, GET /documents/search, POST /documents/search, GET /documents/list, POST /documents/list).',
        'DOCUMENT_SEARCH_UNAVAILABLE'
      );
    }

    throw lastError;
  }

  /**
   * Get document by ID
   */
  async getDocument(id: string): Promise<Document> {
    return this.request<Document>('GET', `/documents/${encodeURIComponent(id)}`);
  }

  /**
   * Update document
   */
  async updateDocument(id: string, data: UpdateDocument): Promise<Document> {
    return this.request<Document>('PUT', `/documents/${encodeURIComponent(id)}`, data);
  }

  /**
   * Download document
   */
  async downloadDocument(
    id: string
  ): Promise<{ url: string; contentType: string; filename: string }> {
    const url = `${this.baseUrl}/documents/${encodeURIComponent(id)}/download`;

    // Return the download URL and metadata
    // The actual download can be done by the caller if needed
    return {
      url,
      contentType: 'application/octet-stream',
      filename: `document-${id}`,
    };
  }

  // ============================================================================
  // SYSTEM DOMAIN
  // ============================================================================

  /**
   * Search apps
   */
  async searchApps(params: SearchParams): Promise<SearchResponse<App>> {
    const query = new URLSearchParams({
      ...(params.query && { query: params.query }),
      page: String(params.page),
      limit: String(Math.min(params.limit, 100)),
    });

    return this.request<SearchResponse<App>>('GET', `/apps?${query.toString()}`);
  }

  /**
   * Get app by ID
   */
  async getApp(id: string): Promise<App> {
    return this.request<App>('GET', `/apps/${encodeURIComponent(id)}`);
  }

  /**
   * Install app
   */
  async installApp(id: string): Promise<App> {
    return this.request<App>('POST', `/apps/${encodeURIComponent(id)}/install`);
  }

  /**
   * Uninstall app
   */
  async uninstallApp(id: string): Promise<void> {
    await this.request<void>('POST', `/apps/${encodeURIComponent(id)}/uninstall`);
  }

  async getMe(): Promise<CurrentUser> {
    const attempts: Array<() => Promise<CurrentUser>> = [
      () => this.request<CurrentUser>('GET', '/accounts/me'),
      () => this.getCurrentUser(),
      () => this.request<CurrentUser>('GET', '/me'),
    ];

    let lastError: unknown;

    for (const attempt of attempts) {
      try {
        return await attempt();
      } catch (error) {
        lastError = error;
        const classification = classifyError(error).classification;
        if (classification === 'resource_not_found' || classification === 'unsupported_endpoint') {
          continue;
        }
        throw error;
      }
    }

    throw lastError;
  }

  private async readApplicationConfiguration(path: string) {
    const result = await this.request<{ meta?: Record<string, unknown>; data?: { setting?: Record<string, unknown> } }>(
      'GET', path, undefined, true
    );
    const setting = result?.data?.setting;
    if (!setting || typeof setting !== 'object' || Array.isArray(setting))
      throw new ApiError(502, 'Boond returned no application configuration.', 'INVALID_RESPONSE');
    return { meta: result.meta ?? {}, data: { setting } };
  }

  /** List provider setting groups without returning their full configuration. */
  async searchSettings(): Promise<SearchResponse<Setting>> {
    const { data: { setting } } = await this.readApplicationConfiguration('/application/settings');
    const data = Object.keys(setting).map(key => ({ id: key, key, category: key, value: undefined }));
    return { data, pagination: { page: 1, limit: data.length || 1, total: data.length } };
  }

  async getSetting(id: string): Promise<Setting> {
    const { data: { setting } } = await this.readApplicationConfiguration('/application/settings');
    if (!Object.hasOwn(setting, id)) throw new NotFoundError('Setting group not found');
    return { id, key: id, category: id, value: setting[id] };
  }

  /** Get the provider dictionary envelope, keeping the setting groups intact. */
  async getDictionary(params?: { language?: 'fr' | 'en' | 'es'; mergeAllLanguages?: boolean }) {
    const query = new URLSearchParams();
    if (params?.language) query.set('language', params.language);
    if (params?.mergeAllLanguages !== undefined) query.set('mergeAllLanguages', String(params.mergeAllLanguages));
    const qs = query.toString();
    return this.readApplicationConfiguration(qs ? '/application/dictionary?' + qs : '/application/dictionary');
  }

  /**
   * Update setting
   */
  async updateSetting(id: string, data: UpdateSetting): Promise<Setting> {
    return this.request<Setting>('PUT', `/settings/${encodeURIComponent(id)}`, data);
  }

  /**
   * Search alerts
   */
  async searchAlerts(params: SearchParams): Promise<SearchResponse<Alert>> {
    const query = new URLSearchParams({
      ...(params.query && { query: params.query }),
      page: String(params.page),
      limit: String(Math.min(params.limit, 100)),
    });

    return this.request<SearchResponse<Alert>>('GET', `/alerts?${query.toString()}`);
  }

  /**
   * Get alert by ID
   */
  async getAlert(id: string): Promise<Alert> {
    return this.request<Alert>('GET', `/alerts/${encodeURIComponent(id)}`);
  }

  /**
   * Update alert
   */
  async updateAlert(id: string, data: { resolved?: boolean }): Promise<Alert> {
    return this.request<Alert>('PUT', `/alerts/${encodeURIComponent(id)}`, data);
  }

  // ============================================================================
  // FLAGS DOMAIN (Task 8)
  // ============================================================================

  /**
   * Search flags
   */
  async searchFlags(params: SearchParams): Promise<SearchResponse<Flag>> {
    const query = new URLSearchParams({
      ...(params.query && { query: params.query }),
      page: String(params.page),
      limit: String(Math.min(params.limit, 100)),
    });

    return this.request<SearchResponse<Flag>>('GET', `/flags?${query.toString()}`);
  }

  /**
   * Get flag by ID
   */
  async getFlag(id: string): Promise<Flag> {
    return this.request<Flag>('GET', `/flags/${encodeURIComponent(id)}`);
  }

  // ============================================================================
  // PERIMETERS DOMAIN (Task 8)
  // ============================================================================

  /**
   * Get application perimeters
   * Returns perimeter configuration, optionally filtered by module
   */
  async getPerimeters(params?: { module?: string }): Promise<Perimeter> {
    const query = new URLSearchParams();
    if (params?.module) {
      query.set('module', params.module);
    }
    const qs = query.toString();
    const path = qs ? `/application/perimeters?${qs}` : '/application/perimeters';
    return this.request<Perimeter>('GET', path);
  }

  async getCurrentUser(): Promise<CurrentUser> {
    const user = await this.request<CurrentUser>('GET', '/application/current-user');
    if (!user?.id) {
      throw new ApiError(502, 'Boond returned no current-user ID.', 'INVALID_RESPONSE');
    }
    return user;
  }
}
