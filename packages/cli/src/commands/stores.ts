import { Flags } from '@oclif/core';
import { BaseCommand } from '../lib/base-command.js';
import { describeStores, listBusinesses, noStoresMessage, openMcp } from '../lib/mcp-command.js';
import { accessLabel, isManaged, isOwned, type Business } from '../lib/queek-mcp.js';
import { readDefaultStore } from '../lib/store-config.js';

export default class Stores extends BaseCommand {
  static override summary = 'List the stores you can use from the terminal.';

  static override description = [
    'Each row is a store p_id, its name, whether it is live or a dev store, and how you hold it: owner, team, managed (a Queek staff or partner grant) or picked as Queek staff. The store marked * is your default (`queek store use <p_id>`); with exactly one store it is used automatically.',
    '--owned lists only the stores you own; --managed lists every other store (team, managed, picked as Queek staff). Both need a Queek server that says how you hold each store. --json carries the raw `access` (and `role` when sent).',
  ].join('\n\n');

  static override examples = ['<%= config.bin %> <%= command.id %>', '<%= config.bin %> <%= command.id %> --owned', '<%= config.bin %> <%= command.id %> --managed --json'];

  static override flags = {
    owned: Flags.boolean({ summary: 'Only the stores you own.', exclusive: ['managed'] }),
    managed: Flags.boolean({ summary: 'Only the stores you reach another way: team, managed or picked as Queek staff.', exclusive: ['owned'] }),
  };

  async run(): Promise<{ stores: Business[]; default_store: string | null }> {
    const { flags } = await this.parse(Stores);
    this.setVerbose(flags.verbose as boolean | undefined);
    const mcp = await openMcp(this.flowIO(), this.config.version).catch((error: unknown) => this.failWith(error));
    try {
      const all = await listBusinesses(mcp).catch((error: unknown) => this.failWith(error));
      const current = readDefaultStore()?.p_id ?? (all.length === 1 ? all[0].p_id : null);
      const wanted = flags.owned ? 'owned' : flags.managed ? 'managed' : null;
      if (wanted && all.length > 0 && all.every((store) => store.access === undefined)) {
        this.error(`--${wanted} needs a newer Queek server: this one does not say how you hold each store yet. Run \`queek stores\` without it.`, { exit: 1 });
      }
      const stores = wanted === 'owned' ? all.filter(isOwned) : wanted === 'managed' ? all.filter(isManaged) : all;
      if (all.length === 0) this.log(noStoresMessage(mcp));
      else if (stores.length === 0) this.log(wanted === 'owned' ? 'You own no stores. `queek stores --managed` shows the ones you reach another way.' : 'No managed stores. `queek stores --owned` shows the ones you own.');
      else this.log(describeStores(stores.map((store) => ({ ...store, name: row(store, current) }))));
      return { stores, default_store: current };
    } finally {
      await mcp.close();
    }
  }
}

/** `name  [live]  owner  *`: the chip and the access follow the name, the default marker stays last. */
function row(store: Business, current: string | null): string {
  const access = accessLabel(store);
  return [store.name, store.kind === 'unknown' ? null : `[${store.kind}]`, access, store.p_id === current ? '*' : null].filter((part) => part !== null).join('  ');
}
