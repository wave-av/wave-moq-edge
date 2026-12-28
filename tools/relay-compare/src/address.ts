/**
 * Turns the `--relay` argument into the URLs a driver dials, and keeps tokens out of anything printed.
 *
 * Cloudflare takes the relay token in the URL path; WAVE takes a join token as `?join=`. So a relay
 * URL is a credential, and only its scheme and host are ever shown.
 */

export interface RelayAddress {
  kind: 'in-process' | 'websocket' | 'moq-rs';
  publishUrl: string;
  subscribeUrl: string;
  /** Safe to print. */
  display: string;
  /** Values to remove from any text a child process or a socket error produced. */
  secrets: string[];
}

export interface AddressOptions {
  namespace: string;
  track: string;
  allowRemote: boolean;
  publishToken?: string;
  subscribeToken?: string;
}

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/;

export function parseRelay(arg: string, o: AddressOptions): RelayAddress {
  if (arg === 'in-process') return { kind: 'in-process', publishUrl: '', subscribeUrl: '', display: 'in-process', secrets: [] };

  let url: URL;
  try {
    url = new URL(arg);
  } catch {
    // Do not echo the argument: it may hold a token.
    throw new Error('--relay must be "in-process", or a ws://, wss://, https:// or moqt:// address');
  }
  if (url.username || url.password) throw new Error('--relay must not contain a user name or password');

  // `moqt:` is not a scheme the URL parser knows, so it does not lower-case the host.
  const host = url.hostname.toLowerCase();
  const loopback = LOOPBACK.test(host);
  if (!loopback && !o.allowRemote)
    throw new Error(`${host} is not this machine. This tool generates load; pass --allow-remote if you mean to send it there`);

  const tokens = [o.publishToken, o.subscribeToken].filter((t): t is string => Boolean(t));
  const display = `${url.protocol}//${url.host}`;

  if (url.protocol === 'ws:' || url.protocol === 'wss:') {
    if (url.protocol === 'ws:' && !loopback) throw new Error('use wss:// for a relay on another machine');
    if (url.pathname !== '/' || url.search) throw new Error('give the WAVE relay address without a path or query; tokens go in the environment');
    const at = (verb: string, token?: string): string => {
      const u = new URL(`/v1/${verb}/${encodeURIComponent(o.namespace)}/${encodeURIComponent(o.track)}`, url);
      if (token) u.searchParams.set('join', token);
      return u.href;
    };
    return {
      kind: 'websocket',
      publishUrl: at('publish', o.publishToken),
      subscribeUrl: at('subscribe', o.subscribeToken),
      display,
      secrets: secretForms(tokens),
    };
  }

  if (url.protocol === 'https:' || url.protocol === 'moqt:') {
    if (url.search || url.hash) throw new Error('the relay address must not have a query or fragment');
    const inPath = url.pathname.split('/').filter(Boolean);
    if (inPath.length > 0 && tokens.length > 0) throw new Error('give the relay token in the address or in the environment, not both');
    const base = `${url.protocol}//${url.host}`;
    const at = (token?: string): string => (token ? `${base}/${encodeURIComponent(token)}` : `${base}${url.pathname || '/'}`);
    return {
      kind: 'moq-rs',
      publishUrl: at(o.publishToken),
      subscribeUrl: at(o.subscribeToken ?? o.publishToken),
      display,
      secrets: secretForms([...tokens, ...inPath]),
    };
  }

  throw new Error(`unsupported relay scheme ${url.protocol}//`);
}

function secretForms(tokens: string[]): string[] {
  return [...new Set(tokens.flatMap((t) => [t, encodeURIComponent(t)]))];
}

/**
 * Remove every known secret from text that came from outside this tool. One pass, longest first: a short
 * secret must not break up a longer one that contains it, or match inside a `<redacted>` marker.
 */
export function scrub(text: string, secrets: string[]): string {
  const longestFirst = secrets.filter(Boolean).sort((a, b) => b.length - a.length);
  if (longestFirst.length === 0) return text;
  const anySecret = new RegExp(longestFirst.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  return text.replace(anySecret, '<redacted>');
}
