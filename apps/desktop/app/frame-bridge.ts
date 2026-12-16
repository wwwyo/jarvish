import type { IframeFetch, IframeFetched } from './frame-iframe.ts';
import type { WrapperClient } from './wrapper.ts';

export type FrameFetcher = (frameId: string, request: IframeFetch) => Promise<IframeFetched>;

export function frameFetcher(client: Pick<WrapperClient, 'frameFetch'>): FrameFetcher {
  return async (frameId, { id, ...request }) => {
    const fetched = await client.frameFetch(frameId, request).catch(() => null);
    if (fetched === null) return { id, error: 'Jarvis did not answer the request.' };
    if (!fetched.ok) return { id, error: fetched.message };
    const { status, statusText, headers, body } = fetched;
    return { id, status, statusText, headers, body };
  };
}
