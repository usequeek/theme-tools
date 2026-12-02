import { Args } from '@oclif/core';
import { BaseCommand } from '../lib/base-command.js';
import { describeInstructions, describeTool, describeToolList, findTool, openMcp } from '../lib/mcp-command.js';
import type { McpTool } from '../lib/queek-mcp.js';

export default class Tools extends BaseCommand {
  static override summary = 'List the Queek tools you can run with `queek call`, or show one.';

  static override description = 'Prints the Queek OS instructions (the rules for using the tools; also `queek instructions`) on stderr, then the tools, one line each on stdout. Give a tool name to see its full description and input schema. --json adds `instructions` and every tool\'s full description and input schema.';

  static override examples = ['<%= config.bin %> <%= command.id %>', '<%= config.bin %> <%= command.id %> --json', '<%= config.bin %> <%= command.id %> list_products'];

  static override args = {
    name: Args.string({ description: 'A tool name: show just that tool, with its input schema.', required: false }),
  };

  async run(): Promise<{ instructions: string | null; tools: McpTool[] } | { instructions: string | null; tool: McpTool }> {
    const { args, flags } = await this.parse(Tools);
    this.setVerbose(flags.verbose as boolean | undefined);
    const mcp = await openMcp(this.flowIO(), this.config.version).catch((error: unknown) => this.failWith(error));
    try {
      const instructions = mcp.getInstructions();
      const tools = await mcp.listTools().catch((error: unknown) => this.failWith(error));
      if (args.name !== undefined) {
        let tool: McpTool;
        try {
          tool = findTool(tools, args.name);
        } catch (error) {
          this.error(error instanceof Error ? error.message : String(error), { exit: 1 });
        }
        this.log(describeTool(tool));
        return { instructions, tool };
      }
      if (instructions) this.logToStderr(describeInstructions(instructions));
      this.log(describeToolList(tools));
      return { instructions, tools };
    } finally {
      await mcp.close();
    }
  }
}
