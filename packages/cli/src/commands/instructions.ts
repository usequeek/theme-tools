import { BaseCommand } from '../lib/base-command.js';
import { openMcp } from '../lib/mcp-command.js';

export default class Instructions extends BaseCommand {
  static override summary = 'Print the rules Queek gives an AI for using its tools.';

  static override description = 'The same instructions an AI connector is sent when it connects: how to name products and other items, what needs the merchant\'s approval, and how to pick a store. If you are an AI agent using `queek call`, read these first. --json prints `{"instructions": …}`.';

  static override examples = ['<%= config.bin %> <%= command.id %>', '<%= config.bin %> <%= command.id %> --json'];

  async run(): Promise<{ instructions: string | null }> {
    const { flags } = await this.parse(Instructions);
    this.setVerbose(flags.verbose as boolean | undefined);
    const mcp = await openMcp(this.flowIO(), this.config.version).catch((error: unknown) => this.failWith(error));
    try {
      const instructions = mcp.getInstructions();
      this.log(instructions ?? 'Queek sent no instructions.');
      return { instructions };
    } finally {
      await mcp.close();
    }
  }
}
