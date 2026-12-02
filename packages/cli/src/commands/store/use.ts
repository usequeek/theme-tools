import { Args } from '@oclif/core';
import { BaseCommand } from '../../lib/base-command.js';
import { describeStores, listBusinesses, openMcp } from '../../lib/mcp-command.js';
import { writeDefaultStore } from '../../lib/store-config.js';

export default class StoreUse extends BaseCommand {
  static override summary = 'Choose the store the terminal commands use by default.';

  static override description = 'Checks the store is one of yours, then saves its p_id next to your login. Override per command with --store.';

  static override examples = ['<%= config.bin %> <%= command.id %> 1095'];

  static override args = {
    p_id: Args.string({ description: 'The store p_id (see `queek stores`).', required: true }),
  };

  async run(): Promise<{ store: string; name: string }> {
    const { args, flags } = await this.parse(StoreUse);
    this.setVerbose(flags.verbose as boolean | undefined);
    const mcp = await openMcp(this.flowIO(), this.config.version).catch((error: unknown) => this.failWith(error));
    try {
      const stores = await listBusinesses(mcp).catch((error: unknown) => this.failWith(error));
      const wanted = args.p_id.trim();
      const found = stores.find((store) => store.p_id === wanted);
      if (!found) this.error(`${wanted} is not one of your stores. Yours:\n${describeStores(stores)}`, { exit: 1 });
      writeDefaultStore({ p_id: found.p_id, name: found.name });
      this.log(`Using ${found.p_id}  ${found.name}.`);
      return { store: found.p_id, name: found.name };
    } finally {
      await mcp.close();
    }
  }
}
