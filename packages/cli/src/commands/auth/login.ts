import { Flags } from '@oclif/core';
import { DeveloperApi } from '../../lib/app-api.js';
import { apiBase } from '../../lib/app-auth.js';
import { browserLogin, canOpenBrowser, deviceLogin } from '../../lib/app-session.js';
import { BaseCommand } from '../../lib/base-command.js';

export default class AuthLogin extends BaseCommand {
  static override summary = 'Log in to Queek (developers and store owners; usually automatic).';

  static override description = `One approval signs you in as yourself, for the app commands and for your stores (queek stores, queek call). It opens the browser; with no terminal or no browser here (a sandbox, SSH, CI) it shows a code to approve on the verification page instead, or use --device to ask for that. You pick the stores and whether live stores may be changed on the approval page. No pasted secrets. CI uses QUEEK_APP_AUTOMATION_TOKEN and never logs in.`;

  static override examples = ['<%= config.bin %> <%= command.id %>', '<%= config.bin %> <%= command.id %> --device'];

  static override flags = {
    device: Flags.boolean({ summary: 'Sign in with a device code instead of the browser redirect (the approval link still opens here when a browser can).', default: false }),
  };

  async run(): Promise<{ stored: string }> {
    const { flags } = await this.parse(AuthLogin);
    this.setVerbose(flags.verbose as boolean | undefined);
    const base = apiBase();
    const api = new DeveloperApi(base);
    this.debug(`api base: ${base}`);
    const io = {
      log: (line: string) => this.log(line),
      logError: (line: string) => this.logToStderr(line),
      debug: (line: string) => this.debug(line),
    };

    if (flags.device) return { stored: await deviceLogin(api, io) };
    if (!canOpenBrowser()) {
      io.log('No browser to open here, so this uses a device code.');
      return { stored: await deviceLogin(api, io) };
    }

    try {
      return { stored: await browserLogin(api, base, io) };
    } catch (error) {
      this.logToStderr(`Browser login did not complete (${(error as Error).message}); falling back to --device.`);
      return { stored: await deviceLogin(api, io) };
    }
  }
}
