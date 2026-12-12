/**
 * Resource tools registration
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { BoondAPIClient } from '../../api/client.js';
import {
  resourceSearchSchema,
  createResourceSchema,
  resourceIdSchema,
  updateResourceWithIdSchema,
} from '../../types/schemas.js';
import type { Resource, SearchResponse } from '../../types/boond.js';
import { handleSearchError, handleToolError } from '../../utils/error-handling.js';
import { WRITE_TOOL_ANNOTATIONS, READ_TOOL_ANNOTATIONS } from '../../utils/tool-registry.js';
import { dryRunSchema, dryRunResponse } from '../../utils/dry-run.js';
import { ValidationError } from '../../api/client.js';

function pickString(record: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value;
    }
  }
  return undefined;
}

function pickStatus(resource: Resource): string {
  const record = resource as unknown as Record<string, unknown>;
  const status = pickString(record, ['status', 'state', 'workflowStatus', 'validationStatus']);
  if (status) {
    return status;
  }

  const stateNumber = record['state'];
  if (typeof stateNumber === 'number') {
    return String(stateNumber);
  }

  const isActive = record['isActive'];
  if (typeof isActive === 'boolean') {
    return isActive ? 'active' : 'inactive';
  }

  return 'unknown';
}

function pickEmail(resource: Resource): string {
  const record = resource as unknown as Record<string, unknown>;
  const email = pickString(record, ['email', 'email1', 'email_1', 'mail', 'primaryEmail']);
  if (email) {
    return email;
  }

  const emails = record['emails'];
  if (Array.isArray(emails)) {
    const first = emails.find(value => typeof value === 'string' && value.trim().length > 0);
    if (typeof first === 'string') {
      return first;
    }
  }

  return 'not available';
}

/**
 * Format resource list for display
 */
function formatResourceList(result: SearchResponse<Resource>): string {
  if (result.data.length === 0) {
    return 'No resources found.';
  }

  const resources = result.data.map(resource => {
    const lines: string[] = [];
    lines.push(`👤 ${resource.firstName} ${resource.lastName} (ID: ${resource.id})`);
    lines.push(`   Email: ${pickEmail(resource)}`);
    if (resource.phone) lines.push(`   Phone: ${resource.phone}`);
    lines.push(`   Status: ${pickStatus(resource)}`);
    if (resource.department) lines.push(`   Department: ${resource.department}`);
    if (resource.city) lines.push(`   City: ${resource.city}`);
    if (resource.agencyId) lines.push(`   Agency ID: ${resource.agencyId}`);
    if (resource.skills && resource.skills.length > 0)
      lines.push(`   Skills: ${resource.skills.join(', ')}`);
    if (resource.hourlyRate) lines.push(`   Hourly Rate: $${resource.hourlyRate}`);
    return lines.join('\n');
  });

  const summary = `Found ${result.data.length} resource(s) (Page ${result.pagination.page}/${Math.ceil(result.pagination.total / result.pagination.limit)} of ${result.pagination.total} total)`;

  return `${summary}\n\n${resources.join('\n\n')}`;
}

/**
 * Format single resource details
 */
function formatResource(resource: Resource): string {
  const lines: string[] = [];
  lines.push(`👤 Resource: ${resource.firstName} ${resource.lastName}`);
  lines.push(`ID: ${resource.id}`);
  lines.push(`Email: ${pickEmail(resource)}`);
  if (resource.phone) lines.push(`Phone: ${resource.phone}`);
  lines.push(`Status: ${pickStatus(resource)}`);
  if (resource.department) lines.push(`Department: ${resource.department}`);
  if (resource.city) lines.push(`City: ${resource.city}`);
  if (resource.agencyId) lines.push(`Agency ID: ${resource.agencyId}`);
  if (resource.skills && resource.skills.length > 0)
    lines.push(`Skills: ${resource.skills.join(', ')}`);
  if (resource.hourlyRate) lines.push(`Hourly Rate: $${resource.hourlyRate}`);
  if (resource.createdAt) lines.push(`Created: ${resource.createdAt}`);
  if (resource.updatedAt) lines.push(`Updated: ${resource.updatedAt}`);

  return lines.join('\n');
}

export function registerResourceTools(server: McpServer, client: BoondAPIClient): void {
  /**
   * boond_resources_search - Search resources
   */
  server.registerTool(
    'boond_resources_search',
    {
      description: 'Search resources by verified agency assignment, geographic proximity, or keywords such as name or email',
      inputSchema: resourceSearchSchema.shape,
      annotations: READ_TOOL_ANNOTATIONS,
    },
    async params => {
      try {
        const validated = resourceSearchSchema.parse(params);
        const result = await client.searchResources(validated);
        const text = formatResourceList(result);

        return {
          content: [{ type: 'text', text }],
          structuredContent: { resources: result.data.map(resource => ({
            id: resource.id, firstName: resource.firstName, lastName: resource.lastName,
            agencyId: resource.agencyId, city: resource.city, status: resource.status,
          })), pagination: result.pagination },
        };
      } catch (error) {
        return handleSearchError(error, 'resources');
      }
    }
  );

  /**
   * boond_resources_get - Get resource by ID
   */
  server.registerTool(
    'boond_resources_get',
    {
      description: 'Get a resource by ID',
      inputSchema: resourceIdSchema.shape,
      annotations: READ_TOOL_ANNOTATIONS,
    },
    async params => {
      try {
        const validated = resourceIdSchema.parse(params);
        const resource = await client.getResource(validated.id);
        const text = formatResource(resource);

        return {
          content: [{ type: 'text', text }],
        };
      } catch (error) {
        return handleToolError(error, 'retrieving', 'Resource');
      }
    }
  );

  /**
   * boond_resources_create - Create new resource
   */
  server.registerTool(
    'boond_resources_create',
    {
      description: 'Create a new resource',
      inputSchema: createResourceSchema.merge(dryRunSchema).shape,
      annotations: WRITE_TOOL_ANNOTATIONS,
    },
    async params => {
      try {
        const validated = createResourceSchema.merge(dryRunSchema).parse(params);
        const { dryRun, ...data } = validated;
        if (dryRun) {
          return dryRunResponse('Create Resource', data);
        }
        const resource = await client.createResource(data);
        const text = formatResource(resource);

        return {
          content: [
            {
              type: 'text',
              text: `Resource created successfully!\n\n${text}`,
            },
          ],
        };
      } catch (error) {
        return handleToolError(error, 'creating', 'Resource');
      }
    }
  );

  /**
   * boond_resources_update - Update existing resource
   */
  server.registerTool(
    'boond_resources_update',
    {
      description: 'Update an existing resource',
      inputSchema: updateResourceWithIdSchema.merge(dryRunSchema).shape,
      annotations: WRITE_TOOL_ANNOTATIONS,
    },
    async params => {
      try {
        const validated = updateResourceWithIdSchema.merge(dryRunSchema).parse(params);
        const { dryRun, id, ...updateData } = validated;
        if (dryRun) {
          return dryRunResponse('Update Resource', { id, ...updateData });
        }

        if (!id) {
          throw new ValidationError('Resource ID is required');
        }

        const resource = await client.updateResource(id, updateData);
        const text = formatResource(resource);

        return {
          content: [
            {
              type: 'text',
              text: `Resource updated successfully!\n\n${text}`,
            },
          ],
        };
      } catch (error) {
        return handleToolError(error, 'updating', 'Resource');
      }
    }
  );

  server.registerTool(
    'boond_resources_delete',
    {
      description: 'Delete a resource by ID',
      inputSchema: resourceIdSchema.merge(dryRunSchema).shape,
      annotations: WRITE_TOOL_ANNOTATIONS,
    },
    async params => {
      try {
        const validated = resourceIdSchema.merge(dryRunSchema).parse(params);
        const { dryRun, ...rest } = validated;
        if (dryRun) {
          return dryRunResponse('Delete Resource', { id: rest.id });
        }
        await client.deleteResource(rest.id);
        return {
          content: [
            {
              type: 'text',
              text: `Resource ${rest.id} deleted successfully.`,
            },
          ],
        };
      } catch (error) {
        return handleToolError(error, 'deleting', 'Resource');
      }
    }
  );
}
