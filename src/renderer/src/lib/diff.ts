/** One line of a comparison, as it is shown. */
export interface DiffLine {
  kind: 'add' | 'remove' | 'same' | 'gap' | 'note';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

/** Reads git's unified format for one file. File headers are dropped; the rest keeps its line numbers. */
export function parseDiff(text: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let inHunk = false;
  let left = 0; // lines of the current hunk still to come, old side
  let right = 0;
  let oldLine = 0;
  let newLine = 0;
  for (const line of text.replace(/\n$/, '').split('\n')) {
    const hunk = left <= 0 && right <= 0 ? /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line) : null;
    if (hunk) {
      inHunk = true;
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[3]);
      left = Number(hunk[2] ?? 1);
      right = Number(hunk[4] ?? 1);
      lines.push({ kind: 'gap', oldLine: null, newLine: null, text: hunk[5]!.trim() });
    } else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      lines.push({ kind: 'note', oldLine: null, newLine: null, text: 'This is not a text file, so its content is not compared.' });
    } else if (!inHunk) {
      continue;
    } else if (line.startsWith('\\')) {
      lines.push({ kind: 'note', oldLine: null, newLine: null, text: 'No line break at the end of the file' });
    } else if (left > 0 || right > 0) {
      const content = line.slice(1).replace(/\r$/, '');
      if (line.startsWith('+')) {
        lines.push({ kind: 'add', oldLine: null, newLine: newLine++, text: content });
        right--;
      } else if (line.startsWith('-')) {
        lines.push({ kind: 'remove', oldLine: oldLine++, newLine: null, text: content });
        left--;
      } else {
        lines.push({ kind: 'same', oldLine: oldLine++, newLine: newLine++, text: content });
        left--;
        right--;
      }
    } else inHunk = false;
  }
  return lines;
}
