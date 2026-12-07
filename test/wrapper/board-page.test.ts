import { afterEach, describe, expect, it, vi } from 'vitest';

import { backTo, BOARD_PAGE_COOKIE, BOARD_PAGE_PATH, BoardPage, type OpenBoardPage } from '../../wrapper/board-page.ts';
import { clientHeaders, FakeHarness, HOST, type Setup, setup } from './helpers.ts';

const PAGE = `http://${HOST}${BOARD_PAGE_PATH}`;

let current: Setup | null = null;

afterEach(async () => {
  await current?.cleanup();
  current = null;
});

function boardPage(options: { on?: () => boolean; now?: () => number; script?: () => Promise<string | null> } = {}) {
  const seen: Request[] = [];
  const where: { team: string | null; name: string | null }[] = [];
  let team: string | null = 'team_1';
  const open: OpenBoardPage = vi.fn(async (at) => {
    where.push(at);
    return async (request: Request) => {
      seen.push(request);
      return new Response(`inspected ${new URL(request.url).pathname}`);
    };
  });
  const page = new BoardPage({
    link: { on: options.on ?? (() => true), team: () => team, name: () => null },
    open,
    script: options.script ?? null,
    ...(options.now ? { now: options.now } : {}),
  });
  current = setup(new FakeHarness(), { boardPage: page });
  return {
    app: current.app,
    page,
    seen,
    where,
    open,
    switchTeam: (next: string) => {
      team = next;
    },
  };
}

async function ticketOf(app: Setup['app']): Promise<string> {
  const response = await app.request(`http://${HOST}/board/page`, { method: 'POST', headers: clientHeaders() });
  expect(response.status).toBe(200);
  return ((await response.json()) as { ticket: string }).ticket;
}

async function cookieOf(app: Setup['app']): Promise<string> {
  const response = await app.request(`${PAGE}/open?ticket=${await ticketOf(app)}`, { headers: { host: HOST } });
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe(BOARD_PAGE_PATH);
  const cookie = response.headers.get('set-cookie') ?? '';
  expect(cookie).toMatch(
    new RegExp(`^${BOARD_PAGE_COOKIE}=[A-Za-z0-9_-]{43}; Path=${BOARD_PAGE_PATH}; HttpOnly; SameSite=Strict$`),
  );
  return cookie.split(';')[0] as string;
}

describe('the board page', () => {
  it('gives a ticket only with the client token and only while the board is on', async () => {
    let on = true;
    const { app } = boardPage({ on: () => on });
    const bare = await app.request(`http://${HOST}/board/page`, { method: 'POST', headers: { host: HOST } });
    expect(bare.status).toBe(401);
    await ticketOf(app);
    on = false;
    const off = await app.request(`http://${HOST}/board/page`, { method: 'POST', headers: clientHeaders() });
    expect(off.status).toBe(409);
  });

  it('trades a ticket once for a cookie that opens the page, its script and its proxy', async () => {
    const { app, seen } = boardPage();
    const cookie = await cookieOf(app);
    for (const path of ['', '/', '/app.js', '/board/channels', '/tasks?state=ready']) {
      const response = await app.request(`${PAGE}${path}`, { headers: { host: HOST, cookie } });
      expect(response.status, path).toBe(200);
    }
    expect(seen).toHaveLength(5);
  });

  it('turns away a page without the cookie, with another cookie, or once the board is off', async () => {
    let on = true;
    const { app, seen } = boardPage({ on: () => on });
    const cookie = await cookieOf(app);
    const none = await app.request(PAGE, { headers: { host: HOST } });
    expect(none.status).toBe(403);
    const forged = await app.request(PAGE, {
      headers: { host: HOST, cookie: `${BOARD_PAGE_COOKIE}=${'a'.repeat(43)}` },
    });
    expect(forged.status).toBe(403);
    const token = await app.request(PAGE, { headers: clientHeaders() });
    expect(token.status).toBe(403);
    on = false;
    const off = await app.request(PAGE, { headers: { host: HOST, cookie } });
    expect(off.status).toBe(403);
    expect(seen).toHaveLength(0);
  });

  it('takes a ticket once, and not after a minute', async () => {
    let now = 1_000;
    const { app } = boardPage({ now: () => now });
    const ticket = await ticketOf(app);
    const first = await app.request(`${PAGE}/open?ticket=${ticket}`, { headers: { host: HOST } });
    expect(first.status).toBe(303);
    const again = await app.request(`${PAGE}/open?ticket=${ticket}`, { headers: { host: HOST } });
    expect(again.status).toBe(403);
    const late = await ticketOf(app);
    now += 60_000;
    const expired = await app.request(`${PAGE}/open?ticket=${late}`, { headers: { host: HOST } });
    expect(expired.status).toBe(403);
    const made = await app.request(`${PAGE}/open?ticket=made-up`, { headers: { host: HOST } });
    expect(made.status).toBe(403);
  });

  it('lets the page write from its own origin, and no other origin or host', async () => {
    const { app } = boardPage();
    const cookie = await cookieOf(app);
    const own = await app.request(`${PAGE}/board/messages`, {
      method: 'POST',
      headers: { host: HOST, cookie, origin: `http://${HOST}` },
    });
    expect(own.status).toBe(200);
    const other = await app.request(`${PAGE}/board/messages`, {
      method: 'POST',
      headers: { host: HOST, cookie, origin: 'https://example.com' },
    });
    expect(other.status).toBe(403);
    const elsewhere = await app.request(`http://${HOST}/conversations/main/events`, {
      headers: { ...clientHeaders(), origin: `http://127.0.0.1:1` },
    });
    expect(elsewhere.status).toBe(403);
    const rebound = await app.request(`http://evil.example${BOARD_PAGE_PATH}`, {
      headers: { host: 'evil.example', cookie },
    });
    expect(rebound.status).toBe(403);
  });

  it('turns away a page opened on another board, and opens the new board for a page opened on it', async () => {
    const { app, where, switchTeam } = boardPage();
    const cookie = await cookieOf(app);
    await app.request(PAGE, { headers: { host: HOST, cookie } });
    await app.request(PAGE, { headers: { host: HOST, cookie } });
    switchTeam('team_2');
    const old = await app.request(`${PAGE}/board/messages`, {
      method: 'POST',
      headers: { host: HOST, cookie, origin: `http://${HOST}` },
    });
    expect(old.status).toBe(403);
    const fresh = await cookieOf(app);
    const opened = await app.request(PAGE, { headers: { host: HOST, cookie: fresh } });
    expect(opened.status).toBe(200);
    expect(where).toEqual([
      { team: 'team_1', name: null },
      { team: 'team_2', name: null },
    ]);
  });

  it('sends the page back to where it was, only on the board page', async () => {
    const { app } = boardPage();
    const then = encodeURIComponent(`${BOARD_PAGE_PATH}/tasks?state=ready`);
    const response = await app.request(`${PAGE}/open?ticket=${await ticketOf(app)}&then=${then}`, {
      headers: { host: HOST },
    });
    expect(response.headers.get('location')).toBe(`${BOARD_PAGE_PATH}/tasks?state=ready`);
    expect(backTo(`${BOARD_PAGE_PATH}?thread=812`)).toBe(`${BOARD_PAGE_PATH}?thread=812`);
    for (const away of [
      undefined,
      '',
      '//evil.example/board-page',
      'https://evil.example/board-page',
      '/conversations/main',
      `${BOARD_PAGE_PATH}-other`,
      `${BOARD_PAGE_PATH}/open?ticket=x`,
      `${BOARD_PAGE_PATH}/../conversations`,
      `${BOARD_PAGE_PATH}/\\evil`,
    ]) {
      expect(backTo(away), String(away)).toBe(BOARD_PAGE_PATH);
    }
  });

  it('serves the script built into the app when there is one', async () => {
    const { app, seen } = boardPage({ script: async () => 'console.log(1)' });
    const cookie = await cookieOf(app);
    const response = await app.request(`${PAGE}/app.js`, { headers: { host: HOST, cookie } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(await response.text()).toBe('console.log(1)');
    expect(seen).toHaveLength(0);
  });

  it('says so when the board cannot be opened, and tries again next time', async () => {
    const open = vi
      .fn<OpenBoardPage>()
      .mockRejectedValueOnce(new Error('Not authorized'))
      .mockResolvedValue(async () => new Response('inspected'));
    const page = new BoardPage({ link: { on: () => true, team: () => null, name: () => null }, open, script: null });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failed = await page.handle(new Request(PAGE));
    expect(failed.status).toBe(503);
    const opened = await page.handle(new Request(PAGE));
    expect(await opened.text()).toBe('inspected');
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});
