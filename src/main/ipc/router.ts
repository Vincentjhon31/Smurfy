// Registers one ipcMain handler per contract channel. Every call is checked twice before a handler runs:
// it must come from Smurfy's own page, and its input must match the channel's zod schema.
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { ipcInputs, type IpcChannel, type IpcResult } from '@shared/ipc';
import { UserError } from '../services/context';
import type { Handlers } from '../services';

export function registerIpc(handlers: Handlers, isTrustedUrl: (url: string) => boolean, log: (msg: string) => void): void {
  for (const channel of Object.keys(ipcInputs) as IpcChannel[]) {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, raw: unknown): Promise<IpcResult<unknown>> => {
      const url = event.senderFrame?.url ?? '';
      if (!isTrustedUrl(url) || event.senderFrame?.parent) {
        log(`Blocked IPC call to ${channel} from ${url || 'an unknown frame'}`);
        return { ok: false, error: 'Blocked: this request did not come from Smurfy.' };
      }
      const parsed = ipcInputs[channel].safeParse(raw ?? {});
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return { ok: false, error: issue ? issue.message : 'That request was not valid.' };
      }
      try {
        const handler = handlers[channel] as (input: unknown) => unknown;
        return { ok: true, data: await handler(parsed.data) };
      } catch (error) {
        if (error instanceof UserError) return { ok: false, error: error.message };
        const message = error instanceof Error ? error.message : String(error);
        log(`IPC ${channel} failed: ${error instanceof Error ? (error.stack ?? message) : message}`);
        return { ok: false, error: `Something went wrong: ${message}` };
      }
    });
  }
}
