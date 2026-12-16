import { FRAMES_BEFORE_MEOW, IFRAME, type IframeFetched } from './frame-iframe.ts';

const meow = {
  say: (text: string) => parent.postMessage({ [IFRAME.say]: String(text) }, '*'),
};

const NULL_BODY = new Set([101, 103, 204, 205, 304]);
const fetching = new Map<string, (answer: IframeFetched) => void>();

async function iframeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const reading = request.method === 'GET' || request.method === 'HEAD';
  const body = reading ? undefined : await request.text();
  const id = crypto.randomUUID();
  const answer = await new Promise<IframeFetched>((resolve) => {
    fetching.set(id, resolve);
    parent.postMessage(
      {
        [IFRAME.fetch]: {
          id,
          url: request.url,
          method: request.method,
          headers: Object.fromEntries(request.headers),
          ...(body === undefined ? {} : { body }),
        },
      },
      '*',
    );
  });
  if ('error' in answer) throw new TypeError(answer.error);
  return new Response(NULL_BODY.has(answer.status) || request.method === 'HEAD' ? null : answer.body, {
    status: answer.status,
    statusText: answer.statusText,
    headers: answer.headers,
  });
}

addEventListener('message', (event) => {
  if (event.source !== parent) return;
  const answer = (event.data as Record<string, unknown> | null)?.[IFRAME.fetched] as IframeFetched | undefined;
  if (!answer || typeof answer.id !== 'string') return;
  fetching.get(answer.id)?.(answer);
  fetching.delete(answer.id);
});

Object.assign(globalThis, { meow, [FRAMES_BEFORE_MEOW]: meow, fetch: iframeFetch });
