// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { rm, tempDir } from './helpers.js';

const root = path.resolve(import.meta.dirname, '..');
const spec = (
  JSON.parse(readFileSync(path.join(root, 'app.json'), 'utf8')) as {
    mcpServers: { 'code-reviewer': { command: string; args: string[] } };
  }
).mcpServers['code-reviewer'];

const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'launch-test', version: '0' } },
};

/** Starts app.json's MCP entry exactly as declared, with no shell, and returns its first stdout line. */
function firstReply(home: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(spec.command, spec.args, {
      cwd: home,
      env: { ...process.env, HOME: home, USERPROFILE: home },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const done = (fn: () => void): void => {
      child.kill();
      fn();
    };
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
      const line = out.split('\n')[0];
      if (out.includes('\n')) done(() => resolve(line));
    });
    child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString('utf8')));
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error(`exited ${code} before replying: ${err.slice(0, 400)}`)));
    child.stdin.write(`${JSON.stringify(INITIALIZE)}\n`);
  });
}

const homes: string[] = [];
afterEach(() => {
  while (homes.length) rm(homes.pop()!);
});

// dist/ is committed and CI rebuilds it before the tests.
describe.runIf(existsSync(path.join(root, 'dist', 'server.mjs')))("app.json's MCP entry", () => {
  it('starts the server from the install directory under the home directory, as declared', async () => {
    const home = tempDir('kcr-home-');
    homes.push(home);
    const dist = path.join(home, '.kiro', 'crew', 'apps', 'kiro-code-reviewer', 'dist');
    mkdirSync(dist, { recursive: true });
    cpSync(path.join(root, 'dist', 'server.mjs'), path.join(dist, 'server.mjs'));
    const reply = JSON.parse(await firstReply(home)) as { id: number; result: { serverInfo: { name: string } } };
    expect(reply.id).toBe(1);
    expect(reply.result.serverInfo.name).toBe('kiro-code-reviewer');
  }, 20_000);

  it('fails with an error, not a hang, when the app is not installed there', async () => {
    const home = tempDir('kcr-home-');
    homes.push(home);
    await expect(firstReply(home)).rejects.toThrow(/exited 1 before replying/);
  }, 20_000);
});
