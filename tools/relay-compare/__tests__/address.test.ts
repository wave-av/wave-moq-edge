import { describe, expect, it } from 'vitest';
import { parseRelay, scrub, type AddressOptions } from '../src/address.ts';

const base: AddressOptions = { namespace: 'ns', track: 'video', allowRemote: false };
const remote: AddressOptions = { ...base, allowRemote: true };
const TOKEN = 'example-token/with+chars';

describe('parseRelay', () => {
  it('builds the WAVE publish and subscribe addresses', () => {
    expect(parseRelay('ws://127.0.0.1:8787', base)).toMatchObject({
      kind: 'websocket',
      publishUrl: 'ws://127.0.0.1:8787/v1/publish/ns/video',
      subscribeUrl: 'ws://127.0.0.1:8787/v1/subscribe/ns/video',
      display: 'ws://127.0.0.1:8787',
    });
  });

  it('refuses another machine unless asked, however the address is written', () => {
    for (const a of ['wss://relay.example', 'https://relay.example/x', 'moqt://RELAY.example/x', 'ws://127.0.0.1.relay.example', 'ws://localhost.relay.example'])
      expect(() => parseRelay(a, base), a).toThrow(/--allow-remote/);
    expect(parseRelay('https://relay.example', remote).kind).toBe('moq-rs');
  });

  it('refuses an unencrypted socket to another machine, even when asked', () => {
    expect(() => parseRelay('ws://relay.example', remote)).toThrow(/wss/);
  });

  it('puts each token on its own side only', () => {
    const wave = parseRelay('wss://relay.example', { ...remote, publishToken: 'pub', subscribeToken: 'sub' });
    expect([wave.publishUrl, wave.subscribeUrl].map((u) => new URL(u).search)).toEqual(['?join=pub', '?join=sub']);
    const cf = parseRelay('https://relay.example', { ...remote, publishToken: 'pub', subscribeToken: 'sub' });
    expect([cf.publishUrl, cf.subscribeUrl]).toEqual(['https://relay.example/pub', 'https://relay.example/sub']);
  });

  it('keeps a token out of the printed address and out of errors', () => {
    const a = parseRelay('https://relay.example/secret-in-path', remote);
    expect(a.display).toBe('https://relay.example');
    expect(scrub('dial https://relay.example/secret-in-path failed', a.secrets)).toBe('dial https://relay.example/<redacted> failed');
    const env = parseRelay('https://relay.example', { ...remote, publishToken: TOKEN });
    expect(scrub(`${TOKEN} ${encodeURIComponent(TOKEN)}`, env.secrets)).toBe('<redacted> <redacted>');
    for (const bad of [`https://u:${TOKEN}@relay.example`, `not a url ${TOKEN}`, `https://relay.example/?t=${TOKEN}`, `ftp://relay.example/${TOKEN}`]) {
      let message = '';
      try {
        parseRelay(bad, remote);
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).not.toBe('');
      expect(message).not.toContain('example-token');
    }
  });

  it('removes a longer token that starts with a shorter one', () => {
    const env = parseRelay('https://relay.example', { ...remote, publishToken: 'abc', subscribeToken: 'abcdefSECRET' });
    expect(scrub('dial https://relay.example/abcdefSECRET failed', env.secrets)).toBe('dial https://relay.example/<redacted> failed');
    const path = parseRelay('https://relay.example/e/eyJhbGciOi.example', remote);
    expect(scrub('/e/eyJhbGciOi.example', path.secrets)).toBe('/<redacted>/<redacted>');
  });

  it('reads a token as plain text, not as a pattern', () => {
    expect(scrub('a+b(c) a.c abc', ['a+b(c)', 'a.c', ''])).toBe('<redacted> <redacted> abc');
    expect(scrub('nothing to hide', [])).toBe('nothing to hide');
  });

  it('refuses a token given twice', () => {
    expect(() => parseRelay('https://relay.example/a', { ...remote, publishToken: 'b' })).toThrow(/not both/);
  });
});
