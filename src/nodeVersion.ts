// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

export const MIN_NODE_MAJOR = 22;

/** Why this Node.js cannot run the app, or null when it can. */
export function nodeTooOld(version: string = process.versions.node): string | null {
  return Number(version.split('.')[0]) >= MIN_NODE_MAJOR
    ? null
    : `Node.js >= ${MIN_NODE_MAJOR} is required (found ${version}).`;
}

/** For the two entry points: Kiro Crew starts them with the first `node` it finds. */
export function exitIfNodeTooOld(): void {
  const why = nodeTooOld();
  if (why === null) return;
  process.stderr.write(`kiro-code-reviewer: ${why}\n`);
  process.exit(1);
}
