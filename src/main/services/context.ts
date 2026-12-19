// What every service needs: the database, a way to push events to the window,
// and the few operating-system actions that only Electron can do (injected so tests can fake them).
import type { IpcEventName, IpcEvents } from '@shared/ipc';
import type { Db } from '../db/client';
import type Database from 'better-sqlite3';

export interface Platform {
  /** Opens a folder or file with the system's default app. Resolves to an error message, or '' on success. */
  openPath(path: string): Promise<string>;
  /** Shows a file as text, whatever Windows would do with it. */
  openAsText(path: string): void;
  /** Shows where a file is, without opening it. */
  showInFolder(path: string): void;
  copyText(text: string): void;
  openExternal(url: string): Promise<void>;
  pickFolder(): Promise<string | null>;
  pickFiles(): Promise<string[]>;
  /** Asks where to save a file. null if the user cancels. */
  pickSavePath(defaultName: string, kind: 'markdown' | 'pdf'): Promise<string | null>;
  /** Prints a page to a PDF file. The page runs no scripts and loads nothing from elsewhere. */
  printToPdf(html: string, file: string): Promise<void>;
  /** Which editor URL schemes have an app registered on this computer. */
  hasProtocolHandler(scheme: string): boolean;
  /** A Windows notification, unless the user is already looking at Smurfy. Clicking it opens what it is about. */
  notify(title: string, body: string, about: { kind: 'conversation' | 'workflow'; id: string } | null): void;
}

export interface ServiceContext {
  db: Db;
  sqlite: Database.Database;
  platform: Platform;
  emit<E extends IpcEventName>(event: E, payload: IpcEvents[E]): void;
}

/** An error whose message is safe and useful to show the user as is. */
export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserError';
  }
}
