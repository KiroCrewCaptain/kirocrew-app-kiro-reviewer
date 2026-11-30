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

/**
 * Starts app.json's MCP entry exactly as declared, with no shell, and returns its first stdout line. `crewHome` is
 * the child's KIROCREW_HOME; without it the variable is unset, as under a default Kiro Crew home.
 */
function firstReply(home: string, crewHome?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.KIROCREW_HOME;
    if (crewHome) env.KIROCREW_HOME = crewHome;
    const child = spawn(spec.command, spec.args, { cwd: home, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
      if (!out.includes('\n')) return;
      child.kill();
      resolve(out.split('\n')[0]);
    });
    child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString('utf8')));
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error(`exited ${code} before replying: ${err.slice(0, 400)}`)));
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
  it('starts the server from ~/.kiro/crew when KIROCREW_HOME is unset', async () => {
    const home = tempHome();
    install(path.join(home, '.kiro', 'crew'));
    expect(serverName(await firstReply(home))).toBe('kiro-code-reviewer');
  }, 20_000);

  it('starts the server from KIROCREW_HOME when it is set', async () => {
    const home = tempHome();
    const crewHome = tempHome();
    install(crewHome);
    expect(serverName(await firstReply(home, crewHome))).toBe('kiro-code-reviewer');
  }, 20_000);

  it('exits 1 with one clear line when the app is not installed there', async () => {
    const err = await firstReply(tempHome()).catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    const message = (err as Error).message;
    expect(message).toMatch(/^exited 1 before replying: kiro-code-reviewer: could not start the MCP server: /);
    expect(message).not.toMatch(/\n\s+at /);
  }, 20_000);
});
