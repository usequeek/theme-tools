import { BaseCommand } from '../../lib/base-command.js';
import { readDefaultStore } from '../../lib/store-config.js';

export default class Store extends BaseCommand {
  static override summary = 'Show the store the terminal commands use by default.';

  static override description = 'Set it with `queek store use <p_id>`. With exactly one store, no default is needed.';

  static override examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<{ store: string | null; name: string | null }> {
    const { flags } = await this.parse(Store);
    this.setVerbose(flags.verbose as boolean | undefined);
    const current = readDefaultStore();
    if (!current) {
      this.log('No default store. Run `queek stores`, then `queek store use <p_id>` (one store is used automatically).');
      return { store: null, name: null };
    }
    this.log(current.name ? `${current.p_id}  ${current.name}` : current.p_id);
    return { store: current.p_id, name: current.name };
  }
}
