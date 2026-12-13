import { createHash } from 'node:crypto';

import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';

export const MCP_URL = 'https://mcp.example.test/mcp';
export const AUTH = 'https://auth.example.test';
const RESOURCE_METADATA = 'https://mcp.example.test/.well-known/oauth-protected-resource/mcp';

export interface FakeAuthorizationOptions {
  registration?: boolean;
  expiresIn?: number;
  authorizationEndpoint?: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

export class FakeAuthorization {
  readonly calls: string[] = [];
  readonly refreshes: string[] = [];
  access = '';
  refresh = '';
  issued = 0;
  readonly #codes = new Map<string, { challenge: string; clientId: string; redirect: string }>();
  readonly #options: FakeAuthorizationOptions;

  constructor(options: FakeAuthorizationOptions = {}) {
    this.#options = options;
  }

  approve(authorizationUrl: string): { redirect: string; state: string; code: string } {
    const url = new URL(authorizationUrl);
    const code = `test-code-${this.#codes.size + 1}`;
    this.#codes.set(code, {
      challenge: url.searchParams.get('code_challenge') ?? '',
      clientId: url.searchParams.get('client_id') ?? '',
      redirect: url.searchParams.get('redirect_uri') ?? '',
    });
    return {
      redirect: url.searchParams.get('redirect_uri') ?? '',
      state: url.searchParams.get('state') ?? '',
      code,
    };
  }

  #tokens(): Response {
    this.issued += 1;
    this.access = `test-access-${this.issued}`;
    this.refresh = `test-refresh-${this.issued}`;
    return json({
      access_token: this.access,
      token_type: 'Bearer',
      refresh_token: this.refresh,
      expires_in: this.#options.expiresIn ?? 3600,
    });
  }

  readonly fetch: FetchLike = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    this.calls.push(`${method} ${url.origin}${url.pathname}`);
    if (url.href === MCP_URL) {
      const authorization = new Headers(init?.headers).get('authorization');
      if (authorization && authorization === `Bearer ${this.access}` && this.access) {
        return json({ jsonrpc: '2.0', id: 0, result: { ok: true } });
      }
      return new Response('unauthorized', {
        status: 401,
        headers: { 'www-authenticate': `Bearer resource_metadata="${RESOURCE_METADATA}"` },
      });
    }
    if (url.href === RESOURCE_METADATA) {
      return json({ resource: MCP_URL, authorization_servers: [AUTH], scopes_supported: ['read'] });
    }
    if (url.origin === AUTH && url.pathname === '/.well-known/oauth-authorization-server') {
      return json({
        issuer: AUTH,
        authorization_endpoint: this.#options.authorizationEndpoint ?? `${AUTH}/authorize`,
        token_endpoint: `${AUTH}/token`,
        ...(this.#options.registration === false ? {} : { registration_endpoint: `${AUTH}/register` }),
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      });
    }
    if (url.origin === AUTH && url.pathname === '/register' && method === 'POST') {
      const metadata = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return json({ ...metadata, client_id: 'test-client' }, 201);
    }
    if (url.origin === AUTH && url.pathname === '/token' && method === 'POST') {
      const body = new URLSearchParams(String(init?.body));
      if (body.get('grant_type') === 'authorization_code') {
        const issued = this.#codes.get(body.get('code') ?? '');
        this.#codes.delete(body.get('code') ?? '');
        const verifier = body.get('code_verifier') ?? '';
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        if (
          !issued ||
          issued.challenge !== challenge ||
          issued.clientId !== body.get('client_id') ||
          issued.redirect !== body.get('redirect_uri') ||
          body.get('resource') !== MCP_URL
        ) {
          return json({ error: 'invalid_grant' }, 400);
        }
        return this.#tokens();
      }
      if (body.get('grant_type') === 'refresh_token') {
        this.refreshes.push(body.get('refresh_token') ?? '');
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (!this.refresh || body.get('refresh_token') !== this.refresh) return json({ error: 'invalid_grant' }, 400);
        return this.#tokens();
      }
    }
    return new Response('not found', { status: 404 });
  };
}
