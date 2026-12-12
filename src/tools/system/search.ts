import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { BoondAPIClient } from '../../api/client.js';
import { classifyError } from '../../utils/error-classification.js';
import { handleSearchError } from '../../utils/error-handling.js';
import { READ_TOOL_ANNOTATIONS } from '../../utils/tool-registry.js';

const entityTypes = ['candidates', 'companies', 'contacts', 'resources', 'projects', 'opportunities'] as const;

const fullTextSearchSchema = z.object({
  query: z.string().min(1, 'Search query is required'),
  entities: z.array(z.enum(entityTypes)).min(1).optional(),
  page: z.number().int().min(1).default(1).describe('Page number within each entity type'),
  limit: z.number().int().min(1).max(20).default(10).describe('Maximum records per entity type'),
});

type SearchItem = { id: string; name: string; details: string | undefined };
type Entity = (typeof entityTypes)[number];

function personName(record: { id: string; firstName?: string; lastName?: string }): string {
  return [record.firstName, record.lastName].filter(Boolean).join(' ').trim() || `#${record.id}`;
}

export function registerFullTextSearchTool(server: McpServer, client: BoondAPIClient): void {
  server.registerTool(
    'boond_fulltext_search',
    {
      description: 'Perform full-text search across multiple entity types and report any failed searches.',
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: fullTextSearchSchema.shape,
    },
    async params => {
      try {
        const { query, entities, page, limit } = fullTextSearchSchema.parse(params);
        const targets = [...new Set(entities ?? entityTypes)];
        const input = { query, page, limit };
        const searches: Record<Entity, () => Promise<SearchItem[]>> = {
          candidates: async () => (await client.searchCandidates(input)).data.map(row => ({
            id: row.id, name: personName(row), details: row.email,
          })),
          companies: async () => (await client.searchCompanies(input)).data.map(row => ({
            id: row.id, name: row.name, details: row.type,
          })),
          contacts: async () => (await client.searchContacts(input)).data.map(row => ({
            id: row.id, name: personName(row), details: row.email,
          })),
          resources: async () => (await client.searchResources(input)).data.map(row => ({
            id: row.id, name: personName(row), details: row.email,
          })),
          projects: async () => (await client.searchProjects(input)).data.map(row => ({
            id: row.id, name: row.name, details: row.status,
          })),
          opportunities: async () => (await client.searchOpportunities(input)).data.map(row => ({
            id: row.id, name: row.name, details: row.value !== undefined ? `Value: ${row.value}` : '',
          })),
        };
        const groups = [];
        const failures = [];
        for (const entity of targets) {
          try {
            groups.push({ entity, items: (await searches[entity]()).slice(0, limit) });
          } catch (error) {
            failures.push({ entity, reason: classifyError(error).classification });
          }
        }

        const total = groups.reduce((count, group) => count + group.items.length, 0);
        const failed = failures.map(({ entity }) => entity).join(', ');
        const lines = !total && !failed
          ? [page === 1 ? `No results found for "${query}" across ${targets.join(', ')}.`
              : `No results found on page ${page} for "${query}" across ${targets.join(', ')}.`]
          : [`Full-Text Search Results for "${query}" (page ${page})`];

        for (const { entity, items } of groups) {
          if (!items.length) continue;
          lines.push(`\n## ${entity} (${items.length})`);
          for (const item of items) {
            lines.push(`  • ${item.name || `#${item.id}`} (ID: ${item.id})`);
            if (item.details) lines.push(`    ${item.details}`);
          }
        }
        if (total) lines.push(`\nResults on this page: ${total}`);
        if (failed) lines.push(`Search failed for ${failed}.`);

        return {
          ...(groups.length === 0 ? { isError: true } : {}),
          content: [{ type: 'text', text: lines.join('\n') }],
          structuredContent: { page, groups, failures },
        };
      } catch (error) {
        return handleSearchError(error, 'full-text search');
      }
    }
  );
}
