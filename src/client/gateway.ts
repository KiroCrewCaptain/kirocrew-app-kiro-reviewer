// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ToolError } from '../errors.js';

/**
 * Client for the gateway's Kiro call routes, used by the page backend: Crew's own route from Crew 0.14,
 * this app's hook (`backend/routes.py`) before that.
 * It signs in to the gateway with the app secret the gateway gave this process, then posts the
 * operation. The Kiro sign-in itself never reaches this process: the gateway attaches it.
 * Secrets, tokens and request bodies are never logged or put in an error message.
 */

export const GATEWAY_TIMEOUT_MS = 30_000;
const DEFAULT_GATEWAY_PORT = '5476';
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const OPERATION_RE = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const MAX_REPLY_BYTES = 8 * 1024 * 1024;

type Env = Record<string, string | undefined>;

export interface GatewayTarget {
  name: string;
  origin: string;
  port: string;
  secret: string;
}

const unavailable = (why: string): ToolError =>
  new ToolError('KIRO_GATEWAY_UNAVAILABLE', `The Kiro Crew gateway is not reachable for Kiro calls: ${why}.`);

/** The gateway's port: `KIROCREW_PORT`, else the port of `dashboard.url` in Crew's config.json, else 5476. */
function gatewayPort(env: Env): string {
  if (env.KIROCREW_PORT && /^\d{1,5}$/.test(env.KIROCREW_PORT)) return env.KIROCREW_PORT;
  const home = env.KIROCREW_HOME || path.join(os.homedir(), '.kiro', 'crew');
  try {
    const raw = JSON.parse(readFileSync(path.join(home, 'config.json'), 'utf8')) as { dashboard?: { url?: unknown } };
    const url = raw.dashboard?.url;
    if (typeof url === 'string' && url) {
      const port = new URL(url.includes('://') ? url : `http://${url}`).port;
      if (port) return port;
    }
  } catch {
    // No config, or no dashboard.url: Crew uses its default port.
  }
  return DEFAULT_GATEWAY_PORT;
}

/**
 * The gateway this page backend runs under. Crew gives the backend its app secret and name; the
 * gateway is on loopback at its dashboard port. A gateway that injects `KIROCREW_GATEWAY_ORIGIN`
 * must also inject `KIROCREW_GATEWAY_ORIGIN_PROOF` (`HMAC-SHA256(app secret, origin)` in hex), and
 * the origin must be a plain loopback http origin, so a spoofed value cannot send the secret away.
 */
export function gatewayTarget(env: Env): GatewayTarget {
  const name = env.KIROCREW_APP_NAME ?? '';
  const injected = env.KIROCREW_GATEWAY_ORIGIN ?? '';
  const origin = injected || `http://127.0.0.1:${gatewayPort(env)}`;
  const proof = env.KIROCREW_GATEWAY_ORIGIN_PROOF ?? '';
  const secret = env.KIROCREW_PROXY_SECRET ?? '';
  if (!NAME_RE.test(name)) throw unavailable('KIROCREW_APP_NAME is missing');
  if (!secret) throw unavailable('the app secret was not provided');
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw unavailable('the gateway origin is not a URL');
  }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol !== 'http:' || !loopback || !url.port || url.pathname !== '/' || url.search || url.hash) {
    throw unavailable('the gateway origin is not a loopback http origin');
  }
  if (injected) {
    const expected = Buffer.from(createHmac('sha256', secret).update(injected).digest('hex'));
    const given = Buffer.from(proof);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw unavailable('the gateway origin proof does not match');
    }
  }
  return { name, origin: url.origin, port: url.port, secret };
}

/** 403s of Crew's Kiro call route that a new app token does not change. */
const GRANT_REFUSALS = new Set(['operation_not_approved', 'app_disabled']);
const MAX_MESSAGE = 300;

interface Failure {
  /** '' when the reply names none. */
  code: string;
  message: string;
  /** The hook's `{"error": {code, message}}`; the gateway's own replies are `{"error": "...", "code": "..."}`. */
  hook: boolean;
  /** The BFF's own error, which Crew's Kiro call route passes along. */
  upstream?: { status: number; type: string; message: string };
}

/** Reads a failed reply in either shape: the hook's (Crew before 0.14) or the gateway's own. */
function failureOf(status: number, body: unknown): Failure {
  const b = body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const text = (v: unknown): string => (typeof v === 'string' && v ? v.slice(0, MAX_MESSAGE) : `HTTP ${status}`);
  if (b.error !== null && typeof b.error === 'object') {
    const e = b.error as { code?: unknown; message?: unknown };
    if (typeof e.code === 'string') return { code: e.code, message: text(e.message), hook: true };
  }
  return {
    code: typeof b.code === 'string' ? b.code : '',
    message: text(b.error),
    hook: false,
    ...(b.upstream !== null && typeof b.upstream === 'object' ? { upstream: b.upstream as Failure['upstream'] } : {}),
  };
}

/** A 401/403 from the gateway's token check, as opposed to an answer about the operation. */
function isGatewayRefusal(status: number, failure: Failure): boolean {
  return (status === 401 || status === 403) && !failure.hook && !GRANT_REFUSALS.has(failure.code);
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text().catch(() => '');
  if (text.length > MAX_REPLY_BYTES) return null;
  try {
    return text ? (JSON.parse(text) as unknown) : null;
  } catch {
    return null;
  }
}

export class GatewayClient {
  private token: string | undefined;

  constructor(
    private readonly target: GatewayTarget,
    private readonly doFetch: typeof fetch,
  ) {}

  private async exchange(): Promise<string> {
    let res: Response;
    try {
      res = await this.doFetch(`${this.target.origin}/api/apps/${this.target.name}/token`, {
        method: 'POST',
        headers: { 'X-App-Secret': this.target.secret },
        redirect: 'error',
        signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
      });
    } catch {
      throw unavailable('the gateway could not be reached');
    }
    const body = (await readJson(res)) as { token?: unknown } | null;
    if (!res.ok || typeof body?.token !== 'string' || body.token === '') {
      throw unavailable(`the gateway refused the app sign-in (HTTP ${res.status})`);
    }
    return body.token;
  }

  private async send(
    method: 'GET' | 'POST',
    path: string,
    payload?: unknown,
  ): Promise<{ status: number; body: unknown }> {
    const token = (this.token ??= await this.exchange());
    let res: Response;
    try {
      res = await this.doFetch(`${this.target.origin}/api/apps/${this.target.name}${path}`, {
        method,
        headers: {
          Cookie: `mc_token_${this.target.port}=${token}`,
          ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(method === 'POST' ? { body: JSON.stringify(payload ?? {}) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
      });
    } catch {
      throw unavailable('the gateway could not be reached');
    }
    return { status: res.status, body: await readJson(res) };
  }

  /** Sends one request; a gateway-level 401/403 means the app token expired, so exchange once more. */
  private async request(
    method: 'GET' | 'POST',
    path: string,
    payload?: unknown,
  ): Promise<{ status: number; body: unknown }> {
    let out = await this.send(method, path, payload);
    if (isGatewayRefusal(out.status, failureOf(out.status, out.body))) {
      this.token = undefined;
      out = await this.send(method, path, payload);
    }
    return out;
  }

  /**
   * Calls one BFF operation and returns its output. `POST /kiro/{operation}` is Crew's own Kiro call route from
   * Crew 0.14 (it forwards the operations in app.json `permissions.kiroOperations` the owner approved) and this
   * app's hook before that.
   */
  async call<T = unknown>(operation: string, payload: Record<string, unknown>): Promise<T> {
    if (!OPERATION_RE.test(operation)) throw new ToolError('VALIDATION_ERROR', 'Invalid Kiro operation name.');
    const { status, body } = await this.request('POST', `/kiro/${operation}`, payload);
    if (status >= 200 && status < 300) return body as T;
    const failure = failureOf(status, body);
    const signIn = failure.code.toUpperCase();
    if (signIn.startsWith('KIRO_SIGN_IN_')) throw new ToolError(signIn, failure.message);
    if (isGatewayRefusal(status, failure)) throw unavailable(`the gateway refused the app token (HTTP ${status})`);
    if (failure.code === 'operation_not_approved') {
      throw new ToolError(
        'KIRO_OPERATIONS_NOT_APPROVED',
        'Kiro Crew has not been allowed to make this app’s Kiro calls yet. Open the Kiro Reviewer app’s page in ' +
          'Apps → Library, choose “Approve these Kiro operations”, then reload this page.',
      );
    }
    // Shaped like callApi's errors so statusFor and the page treat both transports alike.
    const up = failure.upstream;
    if (failure.code === 'kiro_operation_failed' && up) {
      const serviceCode = up.type || 'BFF_ERROR';
      throw new ToolError('SERVICE_ERROR', `${serviceCode}: ${up.message || failure.message}`, {
        httpStatus: up.status >= 400 && up.status < 500 ? up.status : 502,
        serviceCode,
      });
    }
    const serviceCode = failure.code || 'UNKNOWN';
    throw new ToolError('SERVICE_ERROR', `${serviceCode}: ${failure.message}`, { httpStatus: status, serviceCode });
  }

  /**
   * Whether the gateway holds a Kiro sign-in; makes no BFF call. `crewKiroCalls` is set where Crew's own route
   * makes the calls, which go to the region of the sign-in and not to config.json `kiroRegion`.
   */
  async signInStatus(): Promise<{ signedIn: boolean; crewKiroCalls: boolean; idp?: string; hint?: string }> {
    const { status, body } = await this.request('GET', '/kiro/status');
    if (status !== 200 || body === null || typeof body !== 'object') {
      throw unavailable(`the status route answered HTTP ${status}`);
    }
    const b = body as { signedIn?: unknown; crewKiroCalls?: unknown; idp?: unknown; hint?: unknown };
    return {
      signedIn: b.signedIn === true,
      crewKiroCalls: b.crewKiroCalls === true,
      ...(typeof b.idp === 'string' ? { idp: b.idp } : {}),
      ...(typeof b.hint === 'string' ? { hint: b.hint } : {}),
    };
  }
}

const clientsByEnv = new WeakMap<object, GatewayClient>();

/** One client per env object, so the app token is exchanged once and reused across calls. */
export function gatewayClientFor(env: Env, doFetch: typeof fetch = fetch): GatewayClient {
  let client = clientsByEnv.get(env);
  if (!client) {
    client = new GatewayClient(gatewayTarget(env), doFetch);
    clientsByEnv.set(env, client);
  }
  return client;
}
