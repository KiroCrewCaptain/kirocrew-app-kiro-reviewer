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

/** The child ended before it answered. */
class Ended extends Error {
  constructor(
    readonly code: number | null,
    readonly stderr: string,
  ) {
    super(`exited ${code} before replying: ${stderr}`);
  }
}

/**
 * Starts app.json's MCP entry exactly as declared, with no shell, and returns its first stdout line. `crewHome` is
 * the child's KIROCREW_HOME; without it the variable is unset, as under a default Kiro Crew home.
 */
function firstReply(home: string, crewHome?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.KIROCREW_HOME;
    if (crewHome !== undefined) env.KIROCREW_HOME = crewHome;
    const child = spawn(spec.command, spec.args, { cwd: home, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
      if (out.includes('\n')) child.kill();
    });
    child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString('utf8')));
    child.on('error', reject);
    // Settles on 'close', not 'exit': by then stdout and stderr have been read to the end, and the child no longer
    // holds its working directory, which Windows would refuse to remove.
    child.on('close', (code) => (out.includes('\n') ? resolve(out.split('\n')[0]) : reject(new Ended(code, err))));
    child.stdin.write(`${JSON.stringify(INITIALIZE)}\n`);
  });
}

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rm(dirs.pop()!);
});

function tempHome(): string {
  const dir = tempDir('kcr-home-');
  dirs.push(dir);
  return dir;
}

/** Puts the built server where Kiro Crew installs the app under `crewHome`. */
function install(crewHome: string): void {
  const dist = path.join(crewHome, 'apps', 'kiro-code-reviewer', 'dist');
  mkdirSync(dist, { recursive: true });
  cpSync(path.join(root, 'dist', 'server.mjs'), path.join(dist, 'server.mjs'));
}

const serverName = (line: string): string =>
  (JSON.parse(line) as { result: { serverInfo: { name: string } } }).result.serverInfo.name;

// dist/ is committed and CI rebuilds it before the tests.
describe.runIf(existsSync(path.join(root, 'dist', 'server.mjs')))("app.json's MCP entry", () => {
  it.each([
    ['unset', undefined],
    ['blank', '  '],
  ])(
    'starts the server from ~/.kiro/crew when KIROCREW_HOME is %s',
    async (_name, crewHome) => {
      const home = tempHome();
      install(path.join(home, '.kiro', 'crew'));
      expect(serverName(await firstReply(home, crewHome))).toBe('kiro-code-reviewer');
    },
    20_000,
  );

  it('starts the server from KIROCREW_HOME when it is set', async () => {
    const home = tempHome();
    const crewHome = tempHome();
    install(crewHome);
    expect(serverName(await firstReply(home, crewHome))).toBe('kiro-code-reviewer');
  }, 20_000);

  it('exits 1 and says why on stderr when the app is not installed there', async () => {
    const ended = await firstReply(tempHome()).catch((e: unknown) => e);
    expect(ended).toBeInstanceOf(Ended);
    const { code, stderr } = ended as Ended;
    expect(code).toBe(1);
    const lines = stderr.split(/\r?\n/);
    expect(lines.some((l) => l.startsWith('kiro-code-reviewer: could not start the MCP server: '))).toBe(true);
    // The message only, with no stack trace under it.
    expect(lines.some((l) => /^\s+at /.test(l))).toBe(false);
  }, 20_000);
});
