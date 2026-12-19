import { describe, expect, it } from 'vitest';
import { parseDiff } from '../src/renderer/src/lib/diff';

describe('reading a comparison', () => {
  it('numbers lines on both sides', () => {
    const text = 'diff --git a/a.txt b/a.txt\nindex 1..2 100644\n--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,4 @@ function x\n one\n-two\n+TWO\n+more\n three\n\\ No newline at end of file\n@@ -10 +11 @@\n-x\n+y\n';
    expect(parseDiff(text).map((l) => [l.kind, l.oldLine, l.newLine, l.text])).toEqual([
      ['gap', null, null, 'function x'],
      ['same', 1, 1, 'one'],
      ['remove', 2, null, 'two'],
      ['add', null, 2, 'TWO'],
      ['add', null, 3, 'more'],
      ['same', 3, 4, 'three'],
      ['note', null, null, 'No line break at the end of the file'],
      ['gap', null, null, ''],
      ['remove', 10, null, 'x'],
      ['add', null, 11, 'y'],
    ]);
  });

  it("isn't fooled by content that looks like a header", () => {
    const lines = parseDiff('--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n--- a removed line of dashes\n+@@ -9 +9 @@\n ok\n');
    expect(lines.map((l) => [l.kind, l.text])).toEqual([
      ['gap', ''],
      ['remove', '-- a removed line of dashes'],
      ['add', '@@ -9 +9 @@'],
      ['same', 'ok'],
    ]);
  });

  it('says so for files that are not text, and for nothing', () => {
    expect(parseDiff('diff --git a/p.png b/p.png\nBinary files a/p.png and b/p.png differ\n')).toMatchObject([{ kind: 'note' }]);
    expect(parseDiff('')).toEqual([]);
  });
});
