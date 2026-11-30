import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { BoondAPIClient } from '../../api/client.js';
import { z } from 'zod';
import { settingIdSchema, updateSettingWithIdSchema } from '../../types/schemas.js';
import type { Setting, SearchResponse } from '../../types/boond.js';
import { handleSearchError, handleToolError } from '../../utils/error-handling.js';
import { READ_TOOL_ANNOTATIONS, WRITE_TOOL_ANNOTATIONS } from '../../utils/tool-registry.js';
import { dryRunSchema, dryRunResponse } from '../../utils/dry-run.js';

function formatSettingList(result: SearchResponse<Setting>): string {
  if (result.data.length === 0) {
    return 'No settings found.';
  }

  return 'Setting groups: ' + result.data.map(setting => setting.id).join(', ');
}

function formatSetting(setting: Setting): string {
  const lines: string[] = [];
  lines.push(`⚙️ Setting: ${setting.key}`);
  lines.push(`ID: ${setting.id}`);
  if (setting.category) lines.push(`Category: ${setting.category}`);
  lines.push(`Value: ${JSON.stringify(setting.value)}`);
  if (setting.createdAt) lines.push(`Created: ${setting.createdAt}`);
  if (setting.updatedAt) lines.push(`Updated: ${setting.updatedAt}`);

  return lines.join('\n');
}

export function registerSettingTools(server: McpServer, client: BoondAPIClient): void {
  server.registerTool(
    'boond_settings_search',
    {
      description: 'List Boond application setting group IDs',
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: z.object({}).shape,
    },
    async () => {
      try {
        const result = await client.searchSettings();
        const text = formatSettingList(result);

        return {
          content: [{ type: 'text', text }],
        };
      } catch (error) {
        return handleSearchError(error, 'settings');
      }
    }
  );

  server.registerTool(
    'boond_settings_get',
    {
      description: 'Get a Boond application setting group by its ID from boond_settings_search',
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: settingIdSchema.shape,
    },
    async params => {
      try {
        const validated = settingIdSchema.parse(params);
        const setting = await client.getSetting(validated.id);
        const text = formatSetting(setting);

        return {
          content: [{ type: 'text', text }],
        };
      } catch (error) {
        return handleToolError(error, 'retrieving', 'Setting');
      }
    }
  );

  server.registerTool(
    'boond_settings_update',
    {
      description: 'Update a setting by ID',
      annotations: WRITE_TOOL_ANNOTATIONS,
      inputSchema: updateSettingWithIdSchema.merge(dryRunSchema).shape,
    },
    async params => {
      try {
        const validated = updateSettingWithIdSchema.merge(dryRunSchema).parse(params);
        const { id, dryRun, ...updateData } = validated;
        if (dryRun) {
          return dryRunResponse('Update Setting', { id, ...updateData });
        }
        const setting = await client.updateSetting(id, updateData);
        const text = formatSetting(setting);

        return {
          content: [
            {
              type: 'text',
              text: `Setting updated successfully!\n\n${text}`,
            },
          ],
        };
      } catch (error) {
        return handleToolError(error, 'updating', 'Setting');
      }
    }
  );
}
