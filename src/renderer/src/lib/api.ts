// Typed access to the main process. `call` throws an Error whose message is meant for the user.
import type { IpcChannel, IpcEventName, IpcEvents, IpcInput, IpcOutputs, IpcResult } from '@shared/ipc';

interface Bridge {
  invoke(channel: string, input?: unknown): Promise<unknown>;
  on(event: string, callback: (payload: unknown) => void): () => void;
  platform: string;
  pathOf(file: File): string;
}

declare global {
  interface Window {
    smurfy: Bridge;
  }
}

export async function call<C extends IpcChannel>(channel: C, input?: IpcInput<C>): Promise<IpcOutputs[C]> {
  const result = (await window.smurfy.invoke(channel, input ?? {})) as IpcResult<IpcOutputs[C]>;
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

export function on<E extends IpcEventName>(event: E, callback: (payload: IpcEvents[E]) => void): () => void {
  return window.smurfy.on(event, (p) => callback(p as IpcEvents[E]));
}

export const isMac = () => window.smurfy.platform === 'darwin';

/** The folders among what was dropped, as paths. Files are left out. */
export function droppedFolders(data: DataTransfer): string[] {
  return [...data.items].flatMap((item) => {
    const file = item.webkitGetAsEntry()?.isDirectory ? item.getAsFile() : null;
    const path = file ? window.smurfy.pathOf(file) : '';
    return path ? [path] : [];
  });
}
