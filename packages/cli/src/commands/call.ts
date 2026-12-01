import { Args, Flags } from '@oclif/core';
import { BaseCommand } from '../lib/base-command.js';
import { openMcp, runCall } from '../lib/mcp-command.js';

export default class Call extends BaseCommand {
  static override enableJsonFlag = false;

  static override summary = 'Run a Queek tool and print its JSON result.';

  static override description = `Runs one tool from \`queek tools\` on your store, as you. Pass its arguments as one JSON object. The store is --store, else your default (\`queek store use\`), else your only store.

A change that needs your approval prints a link on stderr and exits 3; open it to approve. Do not run the command again. With --wait it waits (up to 10 minutes) for the answer and prints it: exit 0 when approved, 4 when refused or expired.`;

  static override examples = [
    '<%= config.bin %> <%= command.id %> get_store_overview',
    '<%= config.bin %> <%= command.id %> list_products \'{"limit":5}\' --store 1095',
    '<%= config.bin %> <%= command.id %> update_product \'{"product_id":"..."}\' --wait',
  ];

  static override args = {
    tool: Args.string({ description: 'The tool name (see `queek tools`).', required: true }),
    args: Args.string({ description: 'The tool arguments as a JSON object.', required: false }),
  };

  static override flags = {
    store: Flags.string({ summary: 'The store p_id (default: `queek store use`, or your only store).', env: 'QUEEK_STORE' }),
    wait: Flags.boolean({ summary: 'When approval is needed, wait for the answer.', default: false }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(Call);
    this.setVerbose(flags.verbose as boolean | undefined);
    let toolArgs: Record<string, unknown> = {};
    if (args.args !== undefined && args.args.trim() !== '') {
      let parsed: unknown;
      try {
        parsed = JSON.parse(args.args);
      } catch {
        this.error('The arguments are not valid JSON. Pass one object, e.g. \'{"limit":5}\'.', { exit: 1 });
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) this.error('The arguments must be one JSON object, e.g. \'{"limit":5}\'.', { exit: 1 });
      toolArgs = parsed as Record<string, unknown>;
    }
    const io = this.flowIO();
    const mcp = await openMcp(io, this.config.version).catch((error: unknown) => this.failWith(error));
    try {
      const result = await runCall(mcp, { tool: args.tool, args: toolArgs, store: flags.store, wait: flags.wait }, io).catch((error: unknown) => this.failWith(error));
      this.log(typeof result.payload === 'string' ? result.payload : JSON.stringify(result.payload, null, 2));
      if (result.exit !== 0) this.exit(result.exit);
    } finally {
      await mcp.close();
    }
  }
}
