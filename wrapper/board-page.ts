import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { InspectorHandler } from '@vercel/board/inspect';
import { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';

import { BOARD_PAGE } from '../src/desktop.ts';
import type { BoardLink } from './board.ts';
import { BUNDLED, ROOT } from './bundled.ts';

export const BOARD_PAGE_PATH = BOARD_PAGE.path;
export const BOARD_PAGE_SCRIPT = join('dist', 'wrapper', 'board-page.txt');
export const BOARD_PAGE_COOKIE = 'jarvis-board';

const TICKET = /^[A-Za-z0-9_-]{43}$/;
const TICKET_MS = 60_000;
const SESSIONS_KEPT = 8;

export type OpenBoardPage = (where: { team: string | null; name: string | null }) => Promise<InspectorHandler>;

export const openVercelBoardPage: OpenBoardPage = async ({ team, name }) => {
  const [{ board }, { inspector }] = await Promise.all([import('@vercel/board'), import('@vercel/board/inspect')]);
  const owner = board({ ...(team ? { team } : {}), ...(name ? { name, ensure: false } : {}) });
  return inspector({ board: owner, basePath: BOARD_PAGE_PATH });
};

export type PageScript = () => Promise<string | null>;

const bundledScript: PageScript = () => readFile(join(ROOT, BOARD_PAGE_SCRIPT), 'utf8').catch(() => null);

export class BoardPage {
  readonly #link: Pick<BoardLink, 'on' | 'team' | 'name'>;
  readonly #open: OpenBoardPage;
  readonly #script: PageScript | null;
  readonly #now: () => number;
  readonly #tickets = new Map<string, number>();
  #sessions: { id: string; board: string }[] = [];
  #handler: { key: string; handle: Promise<InspectorHandler> } | null = null;

  constructor(options: {
    link: Pick<BoardLink, 'on' | 'team' | 'name'>;
    open?: OpenBoardPage;
    script?: PageScript | null;
    now?: () => number;
  }) {
    this.#link = options.link;
    this.#open = options.open ?? openVercelBoardPage;
    this.#script = options.script === undefined ? (BUNDLED ? bundledScript : null) : options.script;
    this.#now = options.now ?? Date.now;
  }

  ticket(): string | null {
    if (!this.#link.on()) return null;
    const now = this.#now();
    for (const [ticket, until] of this.#tickets) if (until <= now) this.#tickets.delete(ticket);
    const ticket = secret();
    this.#tickets.set(ticket, now + TICKET_MS);
    return ticket;
  }

  session(ticket: string): string | null {
    if (!TICKET.test(ticket)) return null;
    const until = this.#tickets.get(ticket);
    this.#tickets.delete(ticket);
    if (until === undefined || until <= this.#now() || !this.#link.on()) return null;
    const session = secret();
    this.#sessions = [...this.#sessions, { id: session, board: this.#board() }].slice(-SESSIONS_KEPT);
    return session;
  }

  admits(session: string | undefined): boolean {
    if (!session || !this.#link.on()) return false;
    const given = Buffer.from(session);
    const board = this.#board();
    return this.#sessions.some((kept) => {
      const it = Buffer.from(kept.id);
      return it.length === given.length && timingSafeEqual(it, given) && kept.board === board;
    });
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (this.#script && url.pathname === `${BOARD_PAGE_PATH}/app.js`) {
      if (request.method !== 'GET' && request.method !== 'HEAD')
        return new Response('method not allowed', { status: 405 });
      const script = await this.#script();
      if (script === null) return new Response('the board page is not built in', { status: 503 });
      return new Response(script, {
        headers: {
          'content-type': 'text/javascript; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
      });
    }
    let handle: InspectorHandler;
    try {
      handle = await this.#handlerNow();
    } catch (error) {
      console.error(`[jarvis] the board page: ${error instanceof Error ? error.message : String(error)}`);
      return new Response('the board could not be opened', { status: 503 });
    }
    return handle(request);
  }

  #board(): string {
    return JSON.stringify({ team: this.#link.team(), name: this.#link.name() });
  }

  #handlerNow(): Promise<InspectorHandler> {
    const where = { team: this.#link.team(), name: this.#link.name() };
    const key = this.#board();
    if (this.#handler?.key !== key) {
      const handle = this.#open(where);
      this.#handler = { key, handle };
      handle.catch(() => {
        if (this.#handler?.handle === handle) this.#handler = null;
      });
    }
    return this.#handler.handle;
  }
}

export function boardPageRoutes(page: BoardPage): Hono {
  const app = new Hono();
  app.get('/open', (c) => {
    const session = page.session(c.req.query('ticket') ?? '');
    if (!session) return c.text('this link to the board has expired: open it again from the list of spaces', 403);
    setCookie(c, BOARD_PAGE_COOKIE, session, { path: BOARD_PAGE_PATH, httpOnly: true, sameSite: 'Strict' });
    return c.redirect(backTo(c.req.query('then')), 303);
  });
  app.all('*', async (c) => {
    if (!page.admits(getCookie(c, BOARD_PAGE_COOKIE))) {
      return c.text('open the board from the list of spaces', 403);
    }
    return page.handle(c.req.raw);
  });
  return app;
}

export function backTo(then: string | undefined): string {
  if (!then || then.length > 2_000 || /[\\\s]/.test(then)) return BOARD_PAGE_PATH;
  const path = then.split(/[?#]/)[0] ?? '';
  const onPage = path === BOARD_PAGE_PATH || path.startsWith(`${BOARD_PAGE_PATH}/`);
  return onPage && path !== `${BOARD_PAGE_PATH}/open` && !path.includes('/..') ? then : BOARD_PAGE_PATH;
}

function secret(): string {
  return randomBytes(32).toString('base64url');
}
