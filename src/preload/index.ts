// The only bridge between the page and the main process. It exposes these few functions and nothing else:
// no Node APIs, no ipcRenderer, and only the channels listed in the contract.
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import { EVENT_CHANNELS, INVOKE_CHANNELS } from '../shared/channels';

const invokeChannels = new Set<string>(INVOKE_CHANNELS);
const eventChannels = new Set<string>(EVENT_CHANNELS);

const api = {
  invoke(channel: string, input?: unknown): Promise<unknown> {
    if (!invokeChannels.has(channel)) return Promise.resolve({ ok: false, error: `Unknown request: ${channel}` });
    return ipcRenderer.invoke(channel, input ?? {});
  },
  on(event: string, callback: (payload: unknown) => void): () => void {
    if (!eventChannels.has(event)) return () => undefined;
    const listener = (_e: IpcRendererEvent, payload: unknown) => callback(payload);
    ipcRenderer.on(event, listener);
    return () => ipcRenderer.removeListener(event, listener);
  },
  platform: process.platform,
  /** Where a file or folder dropped on the page is on disk. Pages can't see that themselves. */
  pathOf(file: File): string {
    return webUtils.getPathForFile(file);
  },
};

contextBridge.exposeInMainWorld('smurfy', api);
