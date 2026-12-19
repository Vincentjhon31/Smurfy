// Sends a new version to GitHub: tags the last commit v<version> and pushes it with main. The tag starts
// .github/workflows/release.yml, which builds Smurfy and publishes the GitHub release that installed copies update from.
// Before it: raise "version" in package.json, write release-notes/<version>.md, npm run release (tests it and builds it here), commit.
//   npm run ship
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const stop = (why) => {
  console.error(`\nNothing was sent. ${why}`);
  process.exit(1);
};
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const quietly = (...args) => {
  try {
    return git(...args);
  } catch {
    return null;
  }
};

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const tag = `v${version}`;
if (quietly('rev-parse', '--is-inside-work-tree') !== 'true') stop('This folder is not a git repository.');
if (git('branch', '--show-current') !== 'main') stop('Releases are made from main. Switch to it first.');
if (git('status', '--porcelain')) stop('Some changes are not committed. Commit them first, so the release is exactly what is in git.');
if (!existsSync(`release-notes/${version}.md`)) stop(`Write release-notes/${version}.md first. Users read it before they update.`);
if (!quietly('ls-files', '--error-unmatch', `release-notes/${version}.md`)) stop(`release-notes/${version}.md is not committed.`);
if (quietly('rev-parse', '-q', '--verify', `refs/tags/${tag}`)) stop(`The tag ${tag} already exists. Raise the version in package.json for a new release.`);
if (git('ls-remote', '--tags', 'origin', `refs/tags/${tag}`)) stop(`GitHub already has the tag ${tag}. Raise the version in package.json for a new release.`);

git('tag', '-a', tag, '-m', `Smurfy ${version}`);
console.log(`Tagged ${tag}. Sending main and the tag to GitHub…`);
execFileSync('git', ['push', 'origin', 'main', tag], { stdio: 'inherit' });

const remote = git('remote', 'get-url', 'origin').replace(/\.git$/, '').replace(/^git@github\.com:/, 'https://github.com/');
console.log(`\nSent. GitHub builds and publishes Smurfy ${version} now, in about 10 minutes:`);
console.log(`  ${remote}/actions`);
console.log(`  ${remote}/releases/tag/${tag}`);
