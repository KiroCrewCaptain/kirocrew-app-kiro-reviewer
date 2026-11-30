// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { nodeTooOld } from '../src/nodeVersion.js';
import { TOOL_NAMES } from '../src/server.js';
import { CLIENT_VERSION } from '../src/tools/common.js';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string): string => readFileSync(path.join(root, rel), 'utf8');

describe('skill and manifest', () => {
  const skill = read('skills/code-review/SKILL.md');

  it('SKILL.md submits after showing the summary, with no extra confirmation', () => {
    expect(skill).toContain('The user asking for a review is the go-ahead to send the review payload and any context');
    expect(skill).toContain('then submit in the same turn without asking again');
    expect(skill).not.toMatch(/reply yes/);
  });

  it('SKILL.md sends context rounds without asking and always shows a card for a ready review', () => {
    expect(skill).toContain('you answer each round without asking');
    expect(skill).not.toContain('you ask the user before every round');
    expect(skill).toContain('**Always show a card when a review is ready**');
    expect(skill).toContain('paste the Markdown from `code_review_get` verbatim');
    expect(skill).not.toContain('<mcwidget>');
  });

  it('SKILL.md documents the NEEDS_CONTEXT loop, the round cap and the missing-context final message', () => {
    expect(skill).toContain(
      'when `code_review_get` returns `needsContext: true` (status `NEEDS_CONTEXT` with an open round), immediately call `code_review_context_prepare`',
    );
    expect(skill).toContain('it waits while the submitted context is applied');
    expect(skill).toContain('On `CONTEXT_WINDOW_CLOSED`, say so and continue polling');
    expect(skill).toContain('up to 2 rounds per review');
    expect(skill).toContain('`contextRounds: 0`');
    expect(skill).toContain('`completeness.context.missing` is true');
    for (const tool of ['code_review_context_prepare', 'code_review_context_submit']) expect(skill).toContain(tool);
  });

  it('SKILL.md documents the optional intent step and that it is an untrusted claim', () => {
    expect(skill).toMatch(/Write the intent \(optional\)/);
    expect(skill).toContain('untrusted author claim');
    expect(skill).toContain('spec-drift');
    expect(skill).toMatch(/optional `intent`/);
    expect(skill).toContain("collects the branch's commit messages");
  });

  it('SKILL.md documents finding responses and the blocking-acknowledgement gate', () => {
    expect(skill).toContain('## Responses to previous findings');
    expect(skill).toMatch(/`fixed` is a \*\*claim\*\*/);
    expect(skill).toContain('`false_positive | wont_fix | deferred` on a **non-blocking** finding suppresses it');
    expect(skill).toContain(
      'Set `acknowledged: true` on a **blocking** finding only when the user has said to set aside',
    );
    expect(skill).toContain('`counts.blocking` is never reduced');
  });

  it('SKILL.md has frontmatter name and version', () => {
    expect(skill).toMatch(/^---\nname: code-review\n/);
    expect(skill).toMatch(/metadata:\n {2}version: \d+\.\d+\.\d+\n/);
  });

  it('carries one version everywhere: Kiro Crew offers an update only when app.json has a newer one', () => {
    const version = (JSON.parse(read('app.json')) as { version: string }).version;
    expect((JSON.parse(read('package.json')) as { version: string }).version).toBe(version);
    expect(skill).toContain(`metadata:\n  version: ${version}\n`);
    expect(CLIENT_VERSION).toBe(version);
    expect(read('card/main.mjs')).toContain(`version: '${version}'`);
  });

  it('app.json uses only the planned manifest fields and timeout 150000', () => {
    const app = JSON.parse(read('app.json')) as Record<string, unknown> & {
      mcpServers: {
        'code-reviewer': {
          command: string;
          args: unknown[];
          timeout: number;
          autoApprove: string[];
          poolable: boolean;
        };
      };
      permissions: { mcpTools: string[]; kiroOperations: string[] };
    };
    expect(Object.keys(app).sort()).toEqual(
      [
        'name',
        'version',
        'displayName',
        'description',
        'author',
        'iconPath',
        'iconPathDark',
        'license',
        'tags',
        'highlights',
        'screenshots',
        'screenshotsDark',
        'heroImage',
        'heroImageDark',
        'skills',
        'mcpServers',
        'permissions',
        'dependencies',
        'platform',
        'backend',
        'ui',
        'agentTools',
      ].sort(),
    );
    expect(app.name).toBe('kiro-code-reviewer');
    // Crew 0.14 forwards only the operations declared here; the hook forwards only its own OPERATIONS.
    const sent = [...read('src/client/bffApi.ts').matchAll(/\bcall\('([A-Za-z]+)'/g)].map((m) => m[1]).sort();
    const hook = /OPERATIONS = frozenset\(\s*\{([^}]*)\}/.exec(read('backend/routes.py'))?.[1] ?? '';
    expect([...app.permissions.kiroOperations].sort()).toEqual(sent);
    expect([...hook.matchAll(/"([A-Za-z]+)"/g)].map((m) => m[1]).sort()).toEqual(sent);
    expect(app.mcpServers['code-reviewer'].timeout).toBe(150000);
    // No shell (Windows has none) and nothing for the host to expand: on enable Kiro Crew writes this entry to its
    // agent config as declared, and a ${HOME} path reached node unexpanded. The script finds the home directory
    // itself. test/launch.test.ts starts it.
    expect(app.mcpServers['code-reviewer'].command).toBe('node');
    expect(app.mcpServers['code-reviewer'].args).toHaveLength(2);
    expect(app.mcpServers['code-reviewer'].args[0]).toBe('-e');
    expect(app.mcpServers['code-reviewer'].args[1]).not.toMatch(/[$~"]/);
    // Routed through Crew's shared MCP gateway, which is what renders the MCP Apps chat card.
    expect(app.mcpServers['code-reviewer'].poolable).toBe(true);
    expect([...app.mcpServers['code-reviewer'].autoApprove].sort()).toEqual([...TOOL_NAMES].sort());
    expect(app.permissions.mcpTools).toHaveLength(7);
    expect([...app.permissions.mcpTools].sort()).toEqual([...TOOL_NAMES].sort());
  });

  it('refuses a Node.js older than 22 at start, now that no launcher script checks it', () => {
    expect(nodeTooOld('20.11.1')).toBe('Node.js >= 22 is required (found 20.11.1).');
    expect(nodeTooOld('22.0.0')).toBeNull();
    expect(nodeTooOld()).toBeNull();
  });

  it('declares Windows and nothing Crew runs through a POSIX shell there', () => {
    const app = JSON.parse(read('app.json')) as { platform: { os: string[] }; setup?: unknown };
    expect(app.platform.os).toEqual(['macos', 'linux', 'windows']);
    // Crew runs setup hooks through /bin/bash and refuses them on native Windows, which fails the enable.
    expect(app.setup).toBeUndefined();
    // The CI matrix runs the tests on every declared platform.
    const ci = read('.github/workflows/ci.yml');
    for (const runner of ['ubuntu-latest', 'macos-latest', 'windows-latest']) expect(ci).toContain(runner);
  });
});
