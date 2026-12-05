// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff, placeFindings, snippetFor } from '../ui/lib.mjs';

// Verbatim shapes of `git diff --no-color -M` output with core.quotepath=on, which is how the
// app collects the diff it stores and the page re-parses: git appends a TAB to the ---/+++ lines of a
// path that contains a space, and quotes a path with non-ASCII bytes in octal.
const SPACED = [
  'diff --git a/my file.txt b/my file.txt',
  'index 7898192..422c2b7 100644',
  '--- a/my file.txt\t',
  '+++ b/my file.txt\t',
  '@@ -1 +1,2 @@',
  ' a',
  '+b',
  '',
].join('\n');

const ADDED_SPACED = [
  'diff --git a/new file.txt b/new file.txt',
  'new file mode 100644',
  'index 0000000..7898192',
  '--- /dev/null',
  '+++ b/new file.txt\t',
  '@@ -0,0 +1 @@',
  '+a',
  '',
].join('\n');

const NON_ASCII = [
  'diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"',
  'index 7898192..422c2b7 100644',
  '--- "a/caf\\303\\251.txt"',
  '+++ "b/caf\\303\\251.txt"',
  '@@ -1 +1,2 @@',
  ' a',
  '+b',
  '',
].join('\n');

const finding = (file: string) => ({ file, side: 'new' as const, startLine: 2, endLine: 2 });

describe('diff paths the page shows and anchors findings to', () => {
  it('reads a modified path with a space without the tab git appends', () => {
    const [f] = parseUnifiedDiff(SPACED);
    expect([f.oldPath, f.newPath]).toEqual(['my file.txt', 'my file.txt']);
  });

  it('anchors a finding on that file under its diff line, not outside the diff', () => {
    const files = parseUnifiedDiff(SPACED);
    const on = finding('my file.txt');
    const { perFile, outside } = placeFindings(files, [on]);
    expect(outside).toEqual([]);
    expect(perFile[0].anchors).toEqual({ '0:1': [on] });
    expect(snippetFor(files, on, 1)!.lines.map((l) => l.text)).toEqual(['a', 'b']);
  });

  it('reads an added path with a space', () => {
    const [f] = parseUnifiedDiff(ADDED_SPACED);
    expect([f.status, f.newPath]).toEqual(['added', 'new file.txt']);
  });

  it('decodes the octal escapes of a quoted non-ASCII path', () => {
    const [f] = parseUnifiedDiff(NON_ASCII);
    expect([f.oldPath, f.newPath]).toEqual(['café.txt', 'café.txt']);
  });

  it('decodes a quoted renamed path and keeps an escaped backslash', () => {
    const diff = [
      'diff --git "a/old\\303\\251.txt" "b/new\\\\x.txt"',
      'similarity index 100%',
      'rename from "old\\303\\251.txt"',
      'rename to "new\\\\x.txt"',
      '',
    ].join('\n');
    const [f] = parseUnifiedDiff(diff);
    expect([f.status, f.oldPath, f.newPath]).toEqual(['renamed', 'oldé.txt', 'new\\x.txt']);
  });

  it('decodes a quoted non-ASCII path that also holds a space, with the tab after the quote', () => {
    const diff = NON_ASCII.replaceAll('caf\\303\\251.txt', 'caf\\303\\251 x.txt').replace(/^([-+]{3} .*)$/gm, '$1\t');
    const [f] = parseUnifiedDiff(diff);
    expect([f.oldPath, f.newPath]).toEqual(['café x.txt', 'café x.txt']);
  });

  it('keeps a leading U+FEFF in a decoded path', () => {
    const [f] = parseUnifiedDiff(NON_ASCII.replaceAll('caf\\303\\251', '\\357\\273\\277x'));
    expect([f.oldPath, f.newPath]).toEqual(['\uFEFFx.txt', '\uFEFFx.txt']);
  });

  it('decodes the other C escapes git writes in a quoted path', () => {
    const [f] = parseUnifiedDiff(NON_ASCII.replaceAll('caf\\303\\251', 'tab\\there\\r'));
    expect([f.oldPath, f.newPath]).toEqual(['tab\there\r.txt', 'tab\there\r.txt']);
  });

  it('leaves a plain path alone', () => {
    const [f] = parseUnifiedDiff(
      SPACED.replaceAll('my file.txt\t', 'plain.txt').replaceAll('my file.txt', 'plain.txt'),
    );
    expect([f.oldPath, f.newPath]).toEqual(['plain.txt', 'plain.txt']);
  });
});
