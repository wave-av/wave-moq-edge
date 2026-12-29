/**
 * True when a request path could name another host once something resolves it.
 *
 * "new URL('//host/x', origin)" goes to host, and a parser also reads a backslash as a slash. So the path is
 * checked as it came and after each decode of the escapes that can form a slash, a backslash or a dot segment.
 * Other escapes stay as they are, so "/x/https%3A%2F%2Fhost" is an ordinary path.
 */
const ROUTING_ESCAPES = /%(25|2e|2f|5c|09|0a|0d|3[0-9]|4[1-6]|6[1-6])/gi;
const MAX_LAYERS = 4;

function startsWithHost(path: string): boolean {
  const seen = path.replace(/[\t\n\r]/g, '').replace(/\\/g, '/');
  if (seen.startsWith('//')) return true;
  try {
    const base = 'https://relay.invalid';
    const resolved = new URL(seen, base);
    return resolved.origin !== base || resolved.pathname.startsWith('//');
  } catch {
    return true;
  }
}

export function namesAnotherHost(path: string): boolean {
  let candidate = path;
  for (let layer = 0; layer < MAX_LAYERS; layer++) {
    if (startsWithHost(candidate)) return true;
    const decoded = candidate.replace(ROUTING_ESCAPES, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    if (decoded === candidate) return false;
    candidate = decoded;
  }
  // Escaped more often than any real address needs.
  return true;
}
