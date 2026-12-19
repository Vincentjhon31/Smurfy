// Opens a file with Windows' default app, without ever running it. For a script or a program the default action is to
// run it, and an agent may have written that file a moment ago.
import { extname } from 'node:path';
import { UserError, type Platform } from './context';

const SCRIPTS = new Set(['.bat', '.cmd', '.ps1', '.psm1', '.psd1', '.vbs', '.vbe', '.js', '.mjs', '.cjs', '.jse', '.wsf', '.wsh', '.sct', '.hta', '.reg', '.inf', '.py', '.pyw', '.rb', '.pl', '.php', '.sh', '.bash', '.ahk', '.url', '.settingcontent-ms']);
const PROGRAMS = new Set(['.exe', '.com', '.scr', '.pif', '.cpl', '.dll', '.msi', '.msp', '.msc', '.msix', '.appx', '.msixbundle', '.appxbundle', '.appinstaller', '.application', '.gadget', '.jar', '.lnk', '.chm', '.hlp', '.iso', '.img', '.vhd', '.vhdx', '.scf', '.library-ms', '.search-ms', '.diagcab', '.xll']);

export async function openFile(platform: Platform, path: string): Promise<void> {
  // Windows ignores dots and spaces at the end of a name.
  const type = extname(path.replace(/[. ]+$/, '')).toLowerCase();
  if (SCRIPTS.has(type)) return platform.openAsText(path);
  if (PROGRAMS.has(type)) return platform.showInFolder(path);
  const error = await platform.openPath(path);
  if (error) throw new UserError(`Couldn't open it: ${error}`);
}
