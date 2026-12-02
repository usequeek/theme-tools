import { readFileSync } from 'node:fs';
import { Args, Flags } from '@oclif/core';
import { BaseCommand } from '../lib/base-command.js';
import { openMcp, readStdinText, resolveToolArgs, runCall } from '../lib/mcp-command.js';

export default class Call extends BaseCommand {
  static override enableJsonFlag = false;

  static override summary = 'Run a Queek tool and print its JSON result.';

  static override description = `Runs one tool from \`queek tools\` on your store, as you. Pass its arguments as one JSON object, one of three ways: inline, \`--args-file <path>\`, or on stdin (\`-\`, or no argument with JSON piped in). Use exactly one. Read \`queek instructions\` first: they are the rules for using the tools. The store is --store, else your default (\`queek store use\`), else your only store.

A change that needs the merchant's approval prints the approval link and code on stderr, and the JSON result carries them with a \`next\` line saying what to do; the exit code is 3. Open the link to approve; never repeat the call. With --wait it waits (up to 10 minutes) for the answer and prints it: exit 0 when approved, 4 when refused or expired. Exit codes: 0 done, 1 failed, 3 waiting on approval, 4 refused or expired.`;

  static override examples = [
    '<%= config.bin %> <%= command.id %> get_store_overview',
    '<%= config.bin %> <%= command.id %> list_products \'{"limit":5}\' --store 1095',
    '<%= config.bin %> <%= command.id %> update_product \'{"product_id":"..."}\' --wait',
    '<%= config.bin %> <%= command.id %> create_product --args-file product.json',
    'echo \'{"limit":5}\' | <%= config.bin %> <%= command.id %> list_products -',
  ];

  static override args = {
    tool: Args.string({ description: 'The tool name (see `queek tools`).', required: true }),
    args: Args.string({ description: 'The tool arguments as a JSON object, or `-` to read them from stdin.', required: false }),
  };

  static override flags = {
    store: Flags.string({ summary: 'The store p_id (default: `queek store use`, or your only store).', env: 'QUEEK_STORE' }),
    'args-file': Flags.string({ summary: 'Read the tool arguments (one JSON object) from this file.' }),
    wait: Flags.boolean({ summary: 'When approval is needed, wait for the answer.', default: false }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(Call);
    this.setVerbose(flags.verbose as boolean | undefined);
    const toolArgs = await resolveToolArgs({
      inline: args.args,
      file: flags['args-file'],
      readFile: (path) => readFileSync(path, 'utf8'),
      readStdin: (patient) => readStdinText(patient),
    }).catch((error: unknown) => this.error(error instanceof Error ? error.message : String(error), { exit: 1 }));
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
