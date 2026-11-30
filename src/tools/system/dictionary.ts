import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { NotFoundError, type BoondAPIClient } from "../../api/client.js";
import { z } from "zod";
import { READ_TOOL_ANNOTATIONS } from "../../utils/tool-registry.js";
import { handleToolError } from "../../utils/error-handling.js";

const dictionaryParamsSchema = z.object({
  category: z.string().trim().min(1).max(80).optional().describe("Category to return, for example action. Omit to list categories."),
  language: z
    .enum(["fr", "en", "es"])
    .optional()
    .describe("Language for dictionary values (fr, en, or es)"),
  mergeAllLanguages: z
    .boolean()
    .optional()
    .describe("When true, merges values from all languages"),
});

export function registerDictionaryTools(
  server: McpServer,
  client: BoondAPIClient
): void {
  server.registerTool(
    "boond_dictionary_get",
    {
      description: "List Boond dictionary categories or retrieve the values for one category. Use category action for action type IDs and labels.",
      annotations: READ_TOOL_ANNOTATIONS,
      inputSchema: dictionaryParamsSchema.shape,
    },
    async (params) => {
      try {
        const { category, language, mergeAllLanguages } = dictionaryParamsSchema.parse(params);
        const { data: { setting } } = await client.getDictionary({
          ...(language && { language }),
          ...(mergeAllLanguages !== undefined && { mergeAllLanguages }),
        });
        if (category && !Object.hasOwn(setting, category)) throw new NotFoundError("Dictionary category not found");
        const categories = Object.keys(setting);
        const structuredContent = category ? { category, values: setting[category] } : { categories };
        return {
          structuredContent,
          content: [{ type: "text", text: category
            ? JSON.stringify(structuredContent, null, 2)
            : "Dictionary categories: " + categories.join(", ") }],
        };
      } catch (error) {
        return handleToolError(error, "retrieving", "Dictionary");
      }
    }
  );
}
