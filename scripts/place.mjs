// Puts a finished build from release\.staging in place, so release\ always holds exactly one version:
//   release\Smurfy-Setup.exe (+ .blockmap, latest.yml)   the newest installer and its update files, replacing the last ones
//   release\win-unpacked\                                 the same version unpacked, to try it without installing
// npm run release does this by itself. Run it yourself (npm run release:place) after closing a Smurfy that was open
// from release\win-unpacked, since a folder with a running program in it can't be replaced.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const RELEASE = 'release';
export const STAGING = join(RELEASE, '.staging');
export const INSTALLER = 'Smurfy-Setup.exe';
export const UPDATE_FILES = [INSTALLER, `${INSTALLER}.blockmap`, 'latest.yml'];
const UNPACKED = join(RELEASE, 'win-unpacked');

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Renames, trying again for a few seconds: a virus scanner often still reads files that were just made. */
function move(from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      return renameSync(from, to);
    } catch (error) {
      if (attempt >= 10 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      pause(1000);
    }
  }
}

/**
 * Runs a command in Windows PowerShell 5.1, which every Windows has. Started from PowerShell 7, as in GitHub Actions, it
 * would get PowerShell 7's module folders and fail to load its own commands, so it is given none and uses its default ones.
 */
export function powershell(command) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'psmodulepath'));
  return execFileSync('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8', env }).trim();
}

/** Smurfy windows started from release\win-unpacked. Their files are in use, so the folder can't be replaced. */
export function openFromUnpacked() {
  const folder = `${resolve(UNPACKED)}\\`.replaceAll("'", "''");
  // `exit 0`: with no Smurfy running at all, Get-Process would end the command with code 1 although it was told to keep quiet.
  const ids = powershell(`Get-Process Smurfy -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith('${folder}', 'OrdinalIgnoreCase') } | ForEach-Object Id; exit 0`);
  return ids.split(/\s+/).filter(Boolean);
}

/** Returns false if release\win-unpacked still waits for Smurfy to close there. Everything else is in place by then. */
export function place() {
  const staged = (name) => join(STAGING, name);
  if (UPDATE_FILES.every((name) => existsSync(staged(name)))) {
    for (const name of [...UPDATE_FILES, 'builder-debug.yml', 'builder-effective-config.yaml']) rmSync(join(RELEASE, name), { force: true });
    for (const name of UPDATE_FILES) move(staged(name), join(RELEASE, name));
    const hash = createHash('sha256').update(readFileSync(join(RELEASE, INSTALLER))).digest('hex');
    writeFileSync(join(RELEASE, 'SHA256.txt'), `${hash}  ${INSTALLER}\n`);
  }
  if (existsSync(staged('win-unpacked'))) {
    if (openFromUnpacked().length > 0) return false;
    const old = join(RELEASE, '.old-unpacked');
    rmSync(old, { recursive: true, force: true });
    // Moving the old folder aside first fails at once, changing nothing, if one of its files is still open.
    if (existsSync(UNPACKED)) move(UNPACKED, old);
    move(staged('win-unpacked'), UNPACKED);
    rmSync(old, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
  rmSync(STAGING, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  return true;
}

export function waitingMessage() {
  return 'Smurfy is open from release\\win-unpacked, so that folder still has the old version. Close that Smurfy, then run: npm run release:place';
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!existsSync(STAGING)) {
    console.log('Nothing is waiting in release\\.staging. release\\ already has the newest build.');
  } else if (place()) {
    console.log(`Done. release\\${INSTALLER} and release\\win-unpacked have the newest build.`);
  } else {
    console.error(waitingMessage());
    process.exit(1);
  }
}
