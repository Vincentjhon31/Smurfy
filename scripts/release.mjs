// Makes a release: checks everything, builds, packs, signs if a certificate is set up, verifies the result, and puts it in place.
// release\ then holds one version only, the newest:
//   release\Smurfy-Setup.exe        the installer (it replaces the last one), with Smurfy-Setup.exe.blockmap and latest.yml for updates
//   release\win-unpacked\Smurfy.exe the same version unpacked, to try it without installing
//   npm run release                  everything
//   npm run release -- --skip-tests  when you have just run them
// Installed copies look for updates on GitHub (publish in electron-builder.yml). Then: npm run publish:github. See docs/RELEASING.md.
import { execFileSync, execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { INSTALLER, place, RELEASE, STAGING, waitingMessage } from './place.mjs';

const args = process.argv.slice(2);
const stop = (why) => {
  console.error(`\nNo release was made. ${why}`);
  process.exit(1);
};
const run = (command) => {
  console.log(`\n> ${command}`);
  execSync(command, { stdio: 'inherit' });
};

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const builderConfig = readFileSync('electron-builder.yml', 'utf8');
const [owner, repo] = ['owner', 'repo'].map((key) => new RegExp(`^\\s+${key}:\\s*(\\S+)`, 'm').exec(builderConfig)?.[1]);
if (!/^\s*provider:\s*github/m.test(builderConfig) || !owner || !repo) stop('electron-builder.yml names no GitHub repository under publish, so installed copies would not find updates.');
const notes = `release-notes/${version}.md`;
if (!existsSync(notes)) stop(`Write what is new in ${notes} first. Users see it before they update.`);

if (!args.includes('--skip-tests')) {
  run('npm run typecheck');
  run('npm test');
}
run('npm run build');
if (!args.includes('--skip-tests')) run('npx playwright test');
run('npm run notices');

// Built aside first, so a failed build leaves the last good one in release\ as it was.
rmSync(STAGING, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
// The certificate, if there is one, comes from the environment (CSC_LINK and CSC_KEY_PASSWORD), never from a file in this folder.
run(`npx electron-builder --win nsis --publish never "-c.directories.output=${STAGING}" "-c.releaseInfo.releaseNotesFile=${notes}"`);

// ---- Is it what it should be? ----
const installer = join(STAGING, INSTALLER);
if (!existsSync(installer)) stop(`${installer} is missing.`);
const signature = execFileSync('powershell', ['-NoProfile', '-Command', `(Get-AuthenticodeSignature -LiteralPath '${installer.replaceAll("'", "''")}').Status`], { encoding: 'utf8' }).trim();
const signed = signature === 'Valid';
if (!signed && (process.env.CSC_LINK || process.env.WIN_CSC_LINK)) stop(`A certificate was set up, but the installer's signature is “${signature}”.`);
const fuses = execSync(`npx electron-fuses read --app "${join(STAGING, 'win-unpacked', 'Smurfy.exe')}"`, { encoding: 'utf8' });
for (const wanted of ['RunAsNode is Disabled', 'EnableNodeOptionsEnvironmentVariable is Disabled', 'EnableNodeCliInspectArguments is Disabled', 'EnableEmbeddedAsarIntegrityValidation is Enabled', 'OnlyLoadAppFromAsar is Enabled'])
  if (!fuses.includes(wanted)) stop(`A security lock is not set: ${wanted}.`);
const info = readFileSync(join(STAGING, 'latest.yml'), 'utf8');
const hash = createHash('sha512').update(readFileSync(installer)).digest('base64');
if (!info.includes(`version: ${version}`) || !info.includes(hash) || !info.includes(`path: ${INSTALLER}`)) stop('latest.yml does not describe this installer.');
const feed = readFileSync(join(STAGING, 'win-unpacked', 'resources', 'app-update.yml'), 'utf8');
if (!feed.includes(`owner: ${owner}`) || !feed.includes(`repo: ${repo}`)) stop('The unpacked app does not know where to look for updates (resources\\app-update.yml).');

// ---- Put it in place ----
const complete = place();

console.log(`\nSmurfy ${version} is ready.`);
console.log(signed ? 'Signed: yes.' : 'Signed: NO. Windows will warn everyone who installs it. See docs/RELEASING.md.');
console.log(`  ${join(RELEASE, INSTALLER)}            the installer`);
console.log(complete ? `  ${join(RELEASE, 'win-unpacked', 'Smurfy.exe')}   to try it without installing` : `\n${waitingMessage()}`);
console.log(`\nTo offer it to everyone who has Smurfy: npm run publish:github  (https://github.com/${owner}/${repo}/releases)`);
