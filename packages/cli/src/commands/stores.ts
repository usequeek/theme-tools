import { BaseCommand } from '../lib/base-command.js';
import { describeStores, listBusinesses, openMcp } from '../lib/mcp-command.js';
import type { Business } from '../lib/queek-mcp.js';
import { readDefaultStore } from '../lib/store-config.js';

export default class Stores extends BaseCommand {
  static override summary = 'List the stores you can use from the terminal.';

  static override description = 'Each row is a store p_id, its name and whether it is live or a dev store. The store marked * is your default (`queek store use <p_id>`); with exactly one store it is used automatically.';

  static override examples = ['<%= config.bin %> <%= command.id %>', '<%= config.bin %> <%= command.id %> --json'];

  async run(): Promise<{ stores: Business[]; default_store: string | null }> {
    const { flags } = await this.parse(Stores);
    this.setVerbose(flags.verbose as boolean | undefined);
    const mcp = await openMcp(this.flowIO(), this.config.version).catch((error: unknown) => this.failWith(error));
    try {
      const stores = await listBusinesses(mcp).catch((error: unknown) => this.failWith(error));
      const current = readDefaultStore()?.p_id ?? (stores.length === 1 ? stores[0].p_id : null);
      if (stores.length === 0) this.log('No stores yet. Create a dev store with `queek dev-store create`.');
      else this.log(describeStores(stores.map((store) => ({ ...store, name: `${store.name}${store.kind === 'unknown' ? '' : `  [${store.kind}]`}${store.p_id === current ? '  *' : ''}` }))));
      return { stores, default_store: current };
    } finally {
      await mcp.close();
    }
  }
}
