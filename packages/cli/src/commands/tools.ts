import { BaseCommand } from '../lib/base-command.js';
import { openMcp } from '../lib/mcp-command.js';
import type { McpTool } from '../lib/queek-mcp.js';

const firstLine = (text: string): string => {
  const line = text.trim().split('\n')[0]?.trim() ?? '';
  return line.length > 100 ? `${line.slice(0, 99)}…` : line;
};

export default class Tools extends BaseCommand {
  static override summary = 'List the Queek tools you can run with `queek call`.';

  static override description = 'The same tools an AI connector sees, one line each. --json adds every tool\'s full description and input schema.';

  static override examples = ['<%= config.bin %> <%= command.id %>', '<%= config.bin %> <%= command.id %> --json'];

  async run(): Promise<{ tools: McpTool[] }> {
    const { flags } = await this.parse(Tools);
    this.setVerbose(flags.verbose as boolean | undefined);
    const mcp = await openMcp(this.flowIO(), this.config.version).catch((error: unknown) => this.failWith(error));
    try {
      const tools = await mcp.listTools().catch((error: unknown) => this.failWith(error));
      for (const tool of tools) this.log(`${tool.name}  ${firstLine(tool.description)}`.trimEnd());
      return { tools };
    } finally {
      await mcp.close();
    }
  }
}
