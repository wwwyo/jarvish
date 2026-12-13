import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type Server } from 'node:http';

import {
  auth,
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  refreshAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js';
import { OAuthError, ServerError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type {
  AuthorizationServerMetadata,
  OAuthClientInformationMixed,
  OAuthProtectedResourceMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { z } from 'zod';

import type { NoticeKind } from './events.ts';
import type { ExtensionsStore, McpServerEntry } from './extensions.ts';
import { type ReadSecurity, readSecurity, type RunSecurity, runSecurity } from './keychain.ts';
import { fillVariables, headersFor, type ReadKept, type ReadVariable, withVariables } from './mcp-client.ts';
import { shellWord } from './variables.ts';
import type { Words } from './words/index.ts';

export const MCP_OAUTH_SERVICE = 'jarvish.mcp-oauth';
const NOT_FOUND = 44;
const SERVER = /^[A-Za-z0-9_-]{1,40}$/;
export const MAX_GRANT = 16_000;
export const CALLBACK_MS = 5 * 60_000;
export const EARLY_MS = 60_000;
const PROBE_MS = 5_000;

export type SignIn = 'needed' | 'signed-in';

const text = z.string().max(4_000);
const GRANT = z.object({
  origin: text,
  issuer: text,
  resource: text.optional(),
  redirectPort: z.number().int().min(1).max(65_535),
  client: z.object({ clientId: text }),
  discovery: z.object({
    authorizationServerUrl: text,
    resourceMetadataUrl: text.optional(),
    resourceMetadata: z.record(z.string(), z.unknown()).optional(),
    authorizationServerMetadata: z.record(z.string(), z.unknown()).optional(),
  }),
  tokens: z
    .object({
      access: z.string().min(1).max(MAX_GRANT),
      refresh: z.string().max(MAX_GRANT).optional(),
      expiresAt: z.number().optional(),
      scope: text.optional(),
    })
    .optional(),
});

export type OAuthGrant = z.infer<typeof GRANT>;

export interface OAuthKeychainOptions {
  available?: boolean;
  run?: RunSecurity;
  read?: ReadSecurity;
}

export class OAuthKeychain {
  readonly available: boolean;
  readonly #run: RunSecurity;
  readonly #read: ReadSecurity;

  constructor(options: OAuthKeychainOptions = {}) {
    this.available = options.available ?? process.platform === 'darwin';
    this.#run = options.run ?? runSecurity;
    this.#read = options.read ?? readSecurity;
  }

  async read(server: string): Promise<OAuthGrant | null> {
    if (!this.available || !SERVER.test(server)) return null;
    const printed = await this.#read(['find-generic-password', '-s', MCP_OAUTH_SERVICE, '-a', server, '-w']);
    if (printed === null) return null;
    try {
      const parsed = GRANT.safeParse(JSON.parse(printed));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  async save(server: string, grant: OAuthGrant): Promise<boolean> {
    if (!this.available || !SERVER.test(server)) return false;
    const json = JSON.stringify(grant);
    if (json.length > MAX_GRANT || !GRANT.safeParse(grant).success) return false;
    const hex = Buffer.from(json, 'utf8').toString('hex');
    const command = `add-generic-password -U -s ${MCP_OAUTH_SERVICE} -a ${server} -X ${hex}\n`;
    if ((await this.#run(['-i'], command)) !== 0) return false;
    // oxlint-disable-next-line jarvish/no-comments
    // `security -i` ends well even when a command inside failed, and an update may leave the old item, so read it back.
    return (await this.#read(['find-generic-password', '-s', MCP_OAUTH_SERVICE, '-a', server, '-w'])) === json;
  }

  async remove(server: string): Promise<boolean> {
    if (!this.available || !SERVER.test(server)) return true;
    await this.#run(['delete-generic-password', '-s', MCP_OAUTH_SERVICE, '-a', server]);
    return (await this.#run(['find-generic-password', '-s', MCP_OAUTH_SERVICE, '-a', server])) === NOT_FOUND;
  }
}

const SIGN_IN_NEEDED = 'sign-in needed';

export class SignInNeeded extends Error {
  readonly server: string;
  constructor(server: string) {
    super(`${SIGN_IN_NEEDED}: ${server}`);
    this.name = 'SignInNeeded';
    this.server = server;
  }
}

export class RefreshFailed extends Error {
  readonly server: string;
  constructor(server: string) {
    super(`refresh failed for a while: ${server}`);
    this.name = 'RefreshFailed';
    this.server = server;
  }
}

export function isSignInNeeded(error: unknown): boolean {
  return error instanceof SignInNeeded || (error instanceof Error && error.message.includes(SIGN_IN_NEEDED));
}

class NeedsBrowser extends Error {}

export function ownAuthorization(entry: McpServerEntry): boolean {
  const named = [...Object.keys(entry.headers ?? {}), ...(entry.secretHeaders ?? [])];
  return named.some((header) => header.toLowerCase() === 'authorization');
}

export type Refusal =
  | 'no-keychain'
  | 'not-http'
  | 'own-authorization'
  | 'no-oauth'
  | 'not-https'
  | 'no-registration'
  | 'unreachable'
  | 'not-opened'
  | 'failed'
  | 'changed';

export type Found = { authorizationHost: string } | { refused: Refusal };

export type Outcome = 'signed-in' | 'failed' | 'expired' | 'lost' | 'signed-out';

export interface Ended {
  server: string;
  outcome: Outcome;
  conversationId?: string;
}

interface Hint {
  resourceMetadataUrl?: URL;
  scope?: string;
}

interface Discovered {
  state: OAuthDiscoveryState;
  host: string;
  hint: Hint;
}

interface Target {
  url: string;
  headers: Record<string, string>;
}

interface Pending {
  server: string;
  answered: boolean;
  abort: AbortController;
  state: string;
  verifier: string;
  closesAt: number;
  listener: Server;
  port: number;
  timer: NodeJS.Timeout;
  draft: Partial<OAuthGrant> & { origin: string; redirectPort: number };
  host: string;
  hint: Hint;
  conversationId?: string;
}

export interface McpOAuthOptions {
  store: Pick<ExtensionsStore, 'extensions' | 'setMcpServer'>;
  keychain?: OAuthKeychain;
  open(url: string): Promise<boolean>;
  words(): Words;
  fetch?: FetchLike;
  ended?(ended: Ended): void;
  now?(): number;
  callbackMs?: number;
  readKept?: ReadKept;
  readVariable?: ReadVariable;
}

function originOf(url: string | undefined): string | null {
  try {
    return url ? new URL(url).origin : null;
  } catch {
    return null;
  }
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

const SERVER_METADATA = [
  'issuer',
  'authorization_endpoint',
  'token_endpoint',
  'registration_endpoint',
  'response_types_supported',
  'grant_types_supported',
  'code_challenge_methods_supported',
  'token_endpoint_auth_methods_supported',
  'scopes_supported',
] as const;
const RESOURCE_METADATA = ['resource', 'authorization_servers', 'scopes_supported'] as const;

function picked<T extends object>(from: T | undefined, keys: readonly string[]): Record<string, unknown> | undefined {
  if (!from) return undefined;
  const source = from as Record<string, unknown>;
  return Object.fromEntries(keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));
}

function trimmed(state: OAuthDiscoveryState): OAuthGrant['discovery'] {
  return {
    authorizationServerUrl: state.authorizationServerUrl,
    ...(state.resourceMetadataUrl ? { resourceMetadataUrl: state.resourceMetadataUrl } : {}),
    ...(state.resourceMetadata ? { resourceMetadata: picked(state.resourceMetadata, RESOURCE_METADATA) } : {}),
    ...(state.authorizationServerMetadata
      ? { authorizationServerMetadata: picked(state.authorizationServerMetadata, SERVER_METADATA) }
      : {}),
  };
}

function restored(discovery: OAuthGrant['discovery']): OAuthDiscoveryState {
  return {
    authorizationServerUrl: discovery.authorizationServerUrl,
    ...(discovery.resourceMetadataUrl ? { resourceMetadataUrl: discovery.resourceMetadataUrl } : {}),
    ...(discovery.resourceMetadata
      ? { resourceMetadata: discovery.resourceMetadata as OAuthProtectedResourceMetadata }
      : {}),
    ...(discovery.authorizationServerMetadata
      ? { authorizationServerMetadata: discovery.authorizationServerMetadata as AuthorizationServerMetadata }
      : {}),
  };
}

function kept(tokens: OAuthTokens, now: number, before?: OAuthGrant['tokens']): NonNullable<OAuthGrant['tokens']> {
  const refresh = tokens.refresh_token ?? before?.refresh;
  return {
    access: tokens.access_token,
    ...(refresh ? { refresh } : {}),
    ...(tokens.expires_in !== undefined ? { expiresAt: now + tokens.expires_in * 1000 } : {}),
    ...(tokens.scope ? { scope: tokens.scope } : {}),
  };
}

function isHttps(url: string | undefined): boolean {
  try {
    return url !== undefined && new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

function escaped(value: string): string {
  return value.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
}

export function signInNotice(ended: Ended, words: Words): { kind: NoticeKind; message: string } | null {
  if (ended.outcome === 'signed-in') return { kind: 'signed-in', message: words.oauth.signedIn(ended.server) };
  if (ended.outcome === 'expired') return { kind: 'failed', message: words.oauth.expired(ended.server) };
  if (ended.outcome === 'failed') return { kind: 'failed', message: words.oauth.failed(ended.server) };
  return null;
}

export const MCP_TOKEN_FILE = 'jarvis-token';

export function signInHelper(headersUrl: string, tokenFile: string): string {
  return [
    '#!/bin/sh',
    '# Written by Jarvis: asks Jarvis for the headers of a server signed in to. No value is in this file.',
    `exec /usr/bin/curl -fsS --max-time 20 -H @${shellWord(tokenFile)} ${shellWord(headersUrl)}`,
    '',
  ].join('\n');
}

export class McpOAuth {
  readonly keychain: OAuthKeychain;
  readonly #options: McpOAuthOptions;
  readonly #fetch: FetchLike;
  readonly #known = new Map<string, Hint | null>();
  readonly #discovered = new Map<string, Discovered>();
  readonly #pending = new Map<string, Pending>();
  readonly #refreshing = new Map<string, { generation: number; token: Promise<string | null> }>();
  readonly #generations = new Map<string, number>();
  readonly #serials = new Map<string, Promise<unknown>>();
  readonly #listeners = new Set<(ended: Ended) => void>();

  constructor(options: McpOAuthOptions) {
    this.#options = options;
    this.keychain = options.keychain ?? new OAuthKeychain();
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
  }

  listen(listener: (ended: Ended) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #ended(ended: Ended): void {
    this.#options.ended?.(ended);
    for (const listener of this.#listeners) listener(ended);
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  #entry(name: string): McpServerEntry | undefined {
    return this.#options.store.extensions().mcpServers.find((server) => server.name === name);
  }

  #generation(name: string): number {
    return this.#generations.get(name) ?? 0;
  }

  #bump(name: string): void {
    this.#generations.set(name, this.#generation(name) + 1);
  }

  #serial<T>(name: string, run: () => Promise<T>): Promise<T> {
    const next = (this.#serials.get(name) ?? Promise.resolve()).then(run, run);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.#serials.set(name, settled);
    void settled.then(() => {
      if (this.#serials.get(name) === settled) this.#serials.delete(name);
    });
    return next;
  }

  async #target(entry: McpServerEntry): Promise<Target | null> {
    if (entry.type === 'stdio' || !entry.url) return null;
    const env = await withVariables(entry, process.env, this.#options.readVariable);
    const url = fillVariables(entry.url, env);
    const origin = originOf(url);
    if (!origin || origin !== originOf(entry.url)) return null;
    return { url, headers: await headersFor(entry, env, this.#options.readKept) };
  }

  state(entry: McpServerEntry): SignIn | null {
    if (entry.signedInAt) return 'signed-in';
    return this.#known.get(entry.name) ? 'needed' : null;
  }

  needsSignIn(entry: McpServerEntry): boolean {
    return this.state(entry) === 'needed';
  }

  async stateOrProbe(entry: McpServerEntry): Promise<SignIn | null> {
    return entry.signedInAt || this.#known.has(entry.name) ? this.state(entry) : this.probe(entry);
  }

  async probe(entry: McpServerEntry): Promise<SignIn | null> {
    if (entry.type === 'stdio' || !entry.url || ownAuthorization(entry)) return null;
    if (entry.signedInAt) return 'signed-in';
    try {
      const target = await this.#target(entry);
      if (!target) return null;
      const response = await this.#fetch(target.url, {
        method: entry.type === 'sse' ? 'GET' : 'POST',
        headers: {
          ...target.headers,
          accept: entry.type === 'sse' ? 'text/event-stream' : 'application/json, text/event-stream',
          ...(entry.type === 'sse' ? {} : { 'content-type': 'application/json' }),
        },
        ...(entry.type === 'sse'
          ? {}
          : {
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: 0,
                method: 'initialize',
                params: {
                  protocolVersion: '2025-06-18',
                  capabilities: {},
                  clientInfo: { name: 'jarvis', version: '0.1.0' },
                },
              }),
            }),
        signal: AbortSignal.timeout(PROBE_MS),
      });
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 401 && response.headers.has('www-authenticate')) {
        this.#needed(entry.name, response);
        return 'needed';
      }
      this.#known.set(entry.name, null);
      return null;
    } catch {
      return this.state(entry);
    }
  }

  #needed(name: string, response?: Response): void {
    const params = response ? extractWWWAuthenticateParams(response) : {};
    this.#known.set(name, {
      ...(params.resourceMetadataUrl ? { resourceMetadataUrl: params.resourceMetadataUrl } : {}),
      ...(params.scope ? { scope: params.scope } : {}),
    });
  }

  async discover(entry: McpServerEntry): Promise<Found> {
    const discovered = await this.#discover(entry);
    return 'refused' in discovered ? discovered : { authorizationHost: discovered.host };
  }

  async #discover(entry: McpServerEntry): Promise<Discovered | { refused: Refusal }> {
    if (!this.keychain.available) return { refused: 'no-keychain' };
    if (entry.type === 'stdio' || !entry.url) return { refused: 'not-http' };
    if (ownAuthorization(entry)) return { refused: 'own-authorization' };
    const target = await this.#target(entry);
    if (!target) return { refused: 'not-http' };
    const probed = await this.probe({ ...entry, signedInAt: undefined });
    if (probed !== 'needed') return { refused: 'no-oauth' };
    const hint = this.#known.get(entry.name) ?? {};
    let info: Awaited<ReturnType<typeof discoverOAuthServerInfo>>;
    try {
      info = await discoverOAuthServerInfo(target.url, {
        ...(hint.resourceMetadataUrl ? { resourceMetadataUrl: hint.resourceMetadataUrl } : {}),
        fetchFn: this.#fetch,
      });
    } catch {
      return { refused: 'unreachable' };
    }
    const metadata = info.authorizationServerMetadata;
    if (!metadata) return { refused: 'no-oauth' };
    if (!isHttps(info.authorizationServerUrl) || !isHttps(metadata.authorization_endpoint)) {
      return { refused: 'not-https' };
    }
    if (!metadata.registration_endpoint) return { refused: 'no-registration' };
    if (!isHttps(metadata.registration_endpoint) || !isHttps(metadata.token_endpoint)) {
      return { refused: 'not-https' };
    }
    const discovered: Discovered = {
      state: {
        authorizationServerUrl: info.authorizationServerUrl,
        ...(hint.resourceMetadataUrl ? { resourceMetadataUrl: hint.resourceMetadataUrl.href } : {}),
        ...(info.resourceMetadata ? { resourceMetadata: info.resourceMetadata } : {}),
        authorizationServerMetadata: metadata,
      },
      host: new URL(metadata.authorization_endpoint).host,
      hint,
    };
    this.#discovered.set(entry.name, discovered);
    return discovered;
  }

  async signIn(
    entry: McpServerEntry,
    { conversationId, host }: { conversationId?: string; host?: string } = {},
  ): Promise<Found> {
    const origin = originOf(entry.url);
    if (!origin || !entry.url) return { refused: 'not-http' };
    const discovered = this.#discovered.get(entry.name) ?? (await this.#discover(entry));
    if ('refused' in discovered) return discovered;
    if (host !== undefined && discovered.host !== host) return { refused: 'changed' };
    const target = await this.#target(entry);
    if (!target) return { refused: 'not-http' };
    this.#close(entry.name);
    const before = await this.keychain.read(entry.name);
    const sameServer = before?.origin === origin;
    const { listener, port } = await this.#listen(sameServer ? before.redirectPort : 0);
    const callbackMs = this.#options.callbackMs ?? CALLBACK_MS;
    const pending: Pending = {
      server: entry.name,
      answered: false,
      abort: new AbortController(),
      state: randomBytes(32).toString('base64url'),
      verifier: '',
      closesAt: this.#now() + callbackMs,
      listener,
      port,
      timer: setTimeout(() => this.#expire(entry.name, pending), callbackMs),
      draft: {
        origin,
        redirectPort: port,
        ...(sameServer && before.redirectPort === port ? { client: before.client, issuer: before.issuer } : {}),
        discovery: trimmed(discovered.state),
      },
      host: discovered.host,
      hint: discovered.hint,
      ...(conversationId ? { conversationId } : {}),
    };
    pending.timer.unref();
    this.#pending.set(entry.name, pending);
    listener.on('request', (request, response) => void this.#answer(pending, request, response));
    let opened = false;
    const provider = this.#provider(pending, async (url) => {
      if (this.#pending.get(pending.server) !== pending) throw new Error('closed');
      if (url.protocol !== 'https:' || url.host !== pending.host) throw new Error('not-https');
      opened = await this.#options.open(url.href);
      if (!opened) throw new Error('not-opened');
    });
    try {
      await auth(provider, {
        serverUrl: target.url,
        ...(discovered.hint.resourceMetadataUrl ? { resourceMetadataUrl: discovered.hint.resourceMetadataUrl } : {}),
        ...(discovered.hint.scope ? { scope: discovered.hint.scope } : {}),
        fetchFn: this.#fetch,
      });
    } catch (error) {
      if (this.#pending.get(entry.name) === pending) this.#close(entry.name);
      const message = error instanceof Error ? error.message : '';
      if (message === 'not-https') return { refused: 'not-https' };
      if (message === 'not-opened') return { refused: 'not-opened' };
      if (/dynamic client registration/i.test(message)) return { refused: 'no-registration' };
      return { refused: 'failed' };
    }
    if (!opened) {
      if (this.#pending.get(entry.name) === pending) this.#close(entry.name);
      return { refused: 'failed' };
    }
    return { authorizationHost: pending.host };
  }

  #provider(pending: Pending, redirect: (url: URL) => Promise<void>): OAuthClientProvider {
    const redirectUrl = `http://127.0.0.1:${pending.port}/callback`;
    const draft = pending.draft;
    return {
      get redirectUrl() {
        return redirectUrl;
      },
      get clientMetadata() {
        return {
          client_name: 'Jarvis',
          redirect_uris: [redirectUrl],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        };
      },
      state: () => pending.state,
      clientInformation: (): OAuthClientInformationMixed | undefined =>
        draft.client
          ? { client_id: draft.client.clientId, ...(draft.issuer ? { issuer: draft.issuer } : {}) }
          : undefined,
      saveClientInformation: (information) => {
        draft.client = { clientId: information.client_id };
        if (information.issuer) draft.issuer = information.issuer;
      },
      tokens: () => undefined,
      saveTokens: (tokens) => {
        draft.tokens = kept(tokens, this.#now());
        if (tokens.issuer) draft.issuer = tokens.issuer;
      },
      redirectToAuthorization: redirect,
      saveCodeVerifier: (verifier) => {
        pending.verifier = verifier;
      },
      codeVerifier: () => pending.verifier,
      discoveryState: () => (draft.discovery ? restored(draft.discovery) : undefined),
      saveDiscoveryState: (state) => {
        draft.discovery = trimmed(state);
      },
      invalidateCredentials: (scope) => {
        if (scope === 'all' || scope === 'client') delete draft.client;
        if (scope === 'all' || scope === 'tokens') delete draft.tokens;
        if (scope === 'all' || scope === 'verifier') pending.verifier = '';
      },
    };
  }

  async #listen(port: number): Promise<{ listener: Server; port: number }> {
    const tryPort = (wanted: number) =>
      new Promise<Server>((resolve, reject) => {
        const listener = createServer();
        listener.once('error', reject);
        listener.listen(wanted, '127.0.0.1', () => {
          listener.off('error', reject);
          resolve(listener);
        });
      });
    const listener = await tryPort(port).catch(() => tryPort(0));
    const address = listener.address();
    return { listener, port: typeof address === 'object' && address ? address.port : port };
  }

  async #answer(
    pending: Pending,
    request: import('node:http').IncomingMessage,
    response: import('node:http').ServerResponse,
  ): Promise<void> {
    const w = this.#options.words().oauth;
    const page = (status: number, body: string) => {
      response.writeHead(status, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
        'referrer-policy': 'no-referrer',
      });
      response.end(
        `<!doctype html><html><head><meta charset="utf-8"><title>Jarvis</title></head><body style="font:16px -apple-system,system-ui,sans-serif;margin:4em auto;max-width:28em;text-align:center"><p>${escaped(body)}</p></body></html>`,
      );
    };
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (
      request.method !== 'GET' ||
      request.headers.host !== `127.0.0.1:${pending.port}` ||
      url.pathname !== '/callback'
    ) {
      response.writeHead(404).end();
      return;
    }
    const state = url.searchParams.get('state') ?? '';
    if (pending.answered || this.#pending.get(pending.server) !== pending || !sameText(state, pending.state)) {
      page(400, w.pageStale);
      return;
    }
    pending.answered = true;
    const code = url.searchParams.get('code');
    const done = await (code ? this.#exchange(pending, code) : Promise.resolve(false));
    const mine = done || this.#pending.get(pending.server) === pending;
    if (mine) this.#release(pending);
    page(done ? 200 : 400, done ? w.pageDone : w.pageFailed);
    pending.listener.close();
    if (mine) this.#end(pending, done ? 'signed-in' : 'failed');
  }

  async #exchange(pending: Pending, code: string): Promise<boolean> {
    const entry = this.#entry(pending.server);
    if (!entry?.url || originOf(entry.url) !== pending.draft.origin) return false;
    const target = await this.#target(entry);
    if (!target) return false;
    const provider = this.#provider(pending, async () => {
      throw new NeedsBrowser();
    });
    const until = pending.abort.signal;
    try {
      await auth(provider, {
        serverUrl: target.url,
        authorizationCode: code,
        ...(pending.hint.resourceMetadataUrl ? { resourceMetadataUrl: pending.hint.resourceMetadataUrl } : {}),
        fetchFn: (url, init) =>
          this.#fetch(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, until]) : until }),
      });
    } catch {
      return false;
    }
    const draft = pending.draft;
    if (!draft.client || !draft.tokens || !draft.discovery) return false;
    const resource = draft.discovery.resourceMetadata?.resource;
    const grant: OAuthGrant = {
      origin: draft.origin,
      issuer: draft.issuer ?? draft.discovery.authorizationServerUrl,
      ...(typeof resource === 'string' ? { resource } : {}),
      redirectPort: draft.redirectPort,
      client: draft.client,
      discovery: draft.discovery,
      tokens: draft.tokens,
    };
    const current = () => this.#pending.get(pending.server) === pending;
    return this.#serial(pending.server, async () => {
      if (!current() || !(await this.keychain.save(pending.server, grant))) return false;
      const now = this.#entry(pending.server);
      if (!current() || !now || originOf(now.url) !== grant.origin) {
        await this.keychain.remove(pending.server);
        return false;
      }
      this.#bump(pending.server);
      this.#release(pending);
      this.#options.store.setMcpServer({ ...now, signedInAt: this.#now() });
      return true;
    });
  }

  #expire(server: string, pending: Pending): void {
    if (this.#pending.get(server) !== pending) return;
    this.#close(server);
    this.#end(pending, 'expired');
  }

  #release(pending: Pending): void {
    if (this.#pending.get(pending.server) === pending) this.#pending.delete(pending.server);
    clearTimeout(pending.timer);
  }

  #end(pending: Pending, outcome: Outcome): void {
    this.#ended({
      server: pending.server,
      outcome,
      ...(pending.conversationId ? { conversationId: pending.conversationId } : {}),
    });
  }

  #close(server: string): void {
    const pending = this.#pending.get(server);
    if (!pending) return;
    this.#release(pending);
    pending.abort.abort();
    pending.listener.close();
  }

  waiting(server: string): { port: number; closesAt: number } | null {
    const pending = this.#pending.get(server);
    return pending ? { port: pending.port, closesAt: pending.closesAt } : null;
  }

  async signOut(server: string): Promise<boolean> {
    this.#close(server);
    this.#bump(server);
    return this.#serial(server, async () => {
      const removed = await this.keychain.remove(server);
      this.#bump(server);
      if (!removed) return false;
      const entry = this.#entry(server);
      if (entry?.signedInAt) {
        const { signedInAt: _at, ...rest } = entry;
        this.#options.store.setMcpServer(rest);
        if (entry.type !== 'stdio' && !ownAuthorization(entry)) this.#known.set(server, {});
      }
      this.#ended({ server, outcome: 'signed-out' });
      return true;
    });
  }

  async forget(server: string): Promise<boolean> {
    this.#close(server);
    this.#bump(server);
    this.#known.delete(server);
    this.#discovered.delete(server);
    return this.#serial(server, async () => {
      const removed = await this.keychain.remove(server);
      this.#bump(server);
      return removed;
    });
  }

  async access(entry: McpServerEntry, force = false): Promise<string | null> {
    const generation = this.#generation(entry.name);
    const grant = await this.keychain.read(entry.name);
    if (this.#generation(entry.name) !== generation) return this.access(entry);
    if (!grant?.tokens || grant.origin !== originOf(entry.url)) return null;
    const { expiresAt, refresh } = grant.tokens;
    const early = refresh ? EARLY_MS : 0;
    if (!force && (expiresAt === undefined || expiresAt - this.#now() > early)) return grant.tokens.access;
    const running = this.#refreshing.get(entry.name);
    if (running?.generation === generation) return running.token;
    const token: Promise<string | null> = this.#refresh(entry, grant, generation).finally(() => {
      if (this.#refreshing.get(entry.name)?.token === token) this.#refreshing.delete(entry.name);
    });
    this.#refreshing.set(entry.name, { generation, token });
    return token;
  }

  async #refresh(entry: McpServerEntry, grant: OAuthGrant, generation: number): Promise<string | null> {
    const tokens = grant.tokens;
    if (!tokens?.refresh) return this.#lost(entry, grant, generation);
    const discovery = restored(grant.discovery);
    let fresh: OAuthTokens;
    try {
      fresh = await refreshAuthorization(discovery.authorizationServerUrl, {
        ...(discovery.authorizationServerMetadata ? { metadata: discovery.authorizationServerMetadata } : {}),
        clientInformation: { client_id: grant.client.clientId },
        refreshToken: tokens.refresh,
        ...(grant.resource ? { resource: grant.resource } : {}),
        fetchFn: this.#fetch,
      });
    } catch (error) {
      if (error instanceof OAuthError && !(error instanceof ServerError)) return this.#lost(entry, grant, generation);
      throw new RefreshFailed(entry.name);
    }
    const next = { ...grant, tokens: kept(fresh, this.#now(), tokens) };
    const saved = await this.#serial(entry.name, async () => {
      if (this.#generation(entry.name) !== generation) return 'replaced';
      if (!(await this.keychain.save(entry.name, next))) return 'not-saved';
      this.#bump(entry.name);
      return 'saved';
    });
    if (saved === 'replaced') return this.access(entry);
    if (saved === 'not-saved') throw new RefreshFailed(entry.name);
    return next.tokens.access;
  }

  async #lost(entry: McpServerEntry, grant: OAuthGrant, generation: number): Promise<string | null> {
    const replaced = await this.#serial(entry.name, async () => {
      if (this.#generation(entry.name) !== generation) return true;
      const { tokens: _tokens, ...rest } = grant;
      await this.keychain.save(entry.name, rest);
      this.#bump(entry.name);
      const now = this.#entry(entry.name);
      if (now?.signedInAt) {
        const { signedInAt: _at, ...left } = now;
        this.#options.store.setMcpServer(left);
      }
      this.#known.set(entry.name, {});
      this.#ended({ server: entry.name, outcome: 'lost' });
      return false;
    });
    return replaced ? this.access(entry) : null;
  }

  async authorization(entry: McpServerEntry): Promise<string> {
    const token = await this.access(entry);
    if (token === null) throw new SignInNeeded(entry.name);
    return `Bearer ${token}`;
  }

  async headers(entry: McpServerEntry, env: NodeJS.ProcessEnv = process.env): Promise<Record<string, string>> {
    const filled = await withVariables(entry, env, this.#options.readVariable);
    const headers = await headersFor(entry, filled, this.#options.readKept);
    if (entry.signedInAt) headers.Authorization = await this.authorization(entry);
    return headers;
  }

  fetchFor(entry: McpServerEntry): FetchLike {
    const base = this.#fetch;
    const origin = originOf(entry.url);
    return async (url, init) => {
      if (originOf(String(url)) !== origin) return base(url, init);
      const current = this.#entry(entry.name);
      if (!current || originOf(current.url) !== origin) return base(url, init);
      if (!current.signedInAt) {
        const response = await base(url, init);
        if (response.status === 401 && response.headers.has('www-authenticate') && !ownAuthorization(current)) {
          this.#needed(current.name, response);
          await response.body?.cancel().catch(() => undefined);
          throw new SignInNeeded(current.name);
        }
        return response;
      }
      const send = (token: string) => {
        const headers = new Headers(init?.headers);
        headers.set('authorization', `Bearer ${token}`);
        return base(url, { ...init, headers });
      };
      const token = await this.access(current);
      if (token === null) throw new SignInNeeded(current.name);
      const response = await send(token);
      if (response.status !== 401) return response;
      await response.body?.cancel().catch(() => undefined);
      const fresh = await this.access(current, true);
      if (fresh === null) throw new SignInNeeded(current.name);
      return send(fresh);
    };
  }

  close(): void {
    for (const server of this.#pending.keys()) this.#close(server);
  }
}
