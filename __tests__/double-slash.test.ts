import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../index';

const ENV = { GATEWAY_ORIGIN: 'https://api.wave.online' } as any;

// An address such as moq.wave.online//example.com must never make this site fetch another host.
// Until spoke-chassis 0.20.5 it did, and it passed the visitor's headers along (wave-foundation#1765).
const sent: string[] = [];
beforeEach(() => {
  sent.length = 0;
  vi.stubGlobal('fetch', async (input: Request | string | URL) => {
    sent.push(input instanceof Request ? input.url : String(input));
    return new Response('from upstream', { status: 200 });
  });
});
afterEach(() => vi.unstubAllGlobals());

const ask = (path: string) =>
  worker.fetch(new Request('https://moq.wave.online' + path, { headers: { authorization: 'Bearer visitor' } }), ENV, { waitUntil() {}, passThroughOnException() {} } as any);

describe('addresses that name another host', () => {
  it.each([
    '//example.com',
    '///example.com/x',
    '/\\example.com/x',
    '/.//example.com/x',
    '/a/..//example.com/x',
    '/%2e//example.com/x',
    '/%2F/example.com/x',
    '/%5Cexample.com/x',
  ])('answers 404 to %s and sends nothing out', async (path) => {
    const res = await ask(path);
    expect(sent).toEqual([]);
    expect(res.status).toBe(404);
  });

  it('still sends a normal unknown address to the gateway', async () => {
    const res = await ask('/x/a//b?next=//example.com');
    expect(sent).toEqual(['https://api.wave.online/x/a//b?next=//example.com']);
    expect(res.status).toBe(200);
  });
});
