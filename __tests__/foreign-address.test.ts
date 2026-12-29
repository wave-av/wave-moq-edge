import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../index';
import { namesAnotherHost } from '../src/foreign-address';

const ENV = { GATEWAY_ORIGIN: 'https://api.wave.online' } as any;

// An address such as moq.wave.online//example.com must never make this relay fetch another host.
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
    '/%252F/example.com/x',
    '/%25%32%66/example.com/x',
    '/%2525252F/example.com/x',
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

describe('ordinary paths', () => {
  it.each(['/', '/x', '/x//y', '/a/b/../c', '/x/https%3A%2F%2Fexample.com', '/docs/100%25', '/%E2%9C%93'])(
    'lets %s through',
    (path) => expect(namesAnotherHost(path)).toBe(false),
  );
});
