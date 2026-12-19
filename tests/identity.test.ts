import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { appIdentity } from '../src/main/identity';

test('the installed app uses the identity of its shortcut, and a development run does not', () => {
  const appId = /^appId:\s*(\S+)/m.exec(readFileSync('electron-builder.yml', 'utf8'))?.[1];
  expect(appIdentity(true)).toBe(appId);
  expect(appIdentity(false)).not.toBe(appId);
});
