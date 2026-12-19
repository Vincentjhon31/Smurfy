// Publishes what npm run release put in release\ as a GitHub release. Installed copies of Smurfy find it there and offer it.
// Needs the GitHub CLI, signed in (gh auth login), and the public repository named under publish in electron-builder.yml.
//   npm run publish:github              release v<version>, with the notes from release-notes\<version>.md
//   npm run publish:github -- --draft   a draft to look at first. Nobody is offered it until you publish it on github.com
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RELEASE, UPDATE_FILES } from './place.mjs';

const draft = process.argv.includes('--draft');
const stop = (why) => {
  console.error(`\nNothing was published. ${why}`);
  process.exit(1);
};
const gh = (args, options = {}) => execFileSync('gh', args, { encoding: 'utf8', ...options });

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const config = readFileSync('electron-builder.yml', 'utf8');
const [owner, repo] = ['owner', 'repo'].map((key) => new RegExp(`^\\s+${key}:\\s*(\\S+)`, 'm').exec(config)?.[1]);
if (!owner || !repo) stop('electron-builder.yml names no GitHub repository under publish.');
const where = `${owner}/${repo}`;

const files = UPDATE_FILES.map((name) => join(RELEASE, name));
for (const file of files) if (!existsSync(file)) stop(`${file} is missing. Run npm run release first.`);
if (!readFileSync(join(RELEASE, 'latest.yml'), 'utf8').includes(`version: ${version}`)) stop(`release\\latest.yml is not for version ${version}. Run npm run release again.`);
const notes = `release-notes/${version}.md`;
if (!existsSync(notes)) stop(`${notes} is missing.`);

try {
  gh(['--version'], { stdio: 'ignore' });
} catch {
  stop('The GitHub CLI is not installed. Install it with: winget install GitHub.cli');
}
const visibility = (() => {
  try {
    return gh(['repo', 'view', where, '--json', 'visibility', '--jq', '.visibility'], { stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return stop(`https://github.com/${where} does not exist, or this GitHub account can't see it.`);
  }
})();
if (visibility !== 'PUBLIC') stop(`https://github.com/${where} is ${visibility.toLowerCase()}. Installed copies can only read the releases of a public repository.`);
const tag = `v${version}`;
let taken = true;
try {
  gh(['release', 'view', tag, '--repo', where], { stdio: 'ignore' });
} catch {
  taken = false;
}
if (taken) stop(`${where} already has a release ${tag}. Raise the version in package.json, then npm run release.`);

// The tag marks this code: the commit checked out here if this folder is a git repository (it must be pushed), else the newest on GitHub.
let commit = null;
try {
  commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
} catch {
  console.log('This folder is not a git repository, so the tag goes on the newest commit on GitHub.');
}

console.log(`Publishing Smurfy ${version} to https://github.com/${where}/releases …`);
// gh uploads into a hidden draft and shows the release only when every file is there, so nobody gets half of it.
gh(['release', 'create', tag, ...files, '--repo', where, '--title', `Smurfy ${version}`, '--notes-file', notes, ...(commit ? ['--target', commit] : []), ...(draft ? ['--draft'] : ['--latest'])], { stdio: 'inherit' });
console.log(draft ? '\nA draft was made. Publish it on github.com when it looks right.' : `\nPublished. Installed copies offer ${version} within six hours, or at once with Check for updates in Settings.`);
