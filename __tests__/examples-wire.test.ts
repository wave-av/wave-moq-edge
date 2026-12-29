/// <reference types="node" />
// The two examples carry their own copy of the wire codec, so that each stays a single file. This test
// checks those copies against the relay's codec. A copy from another draft fails silently in use.
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { describe, expect, it } from 'vitest';
import * as relay from '../src/moq-wire';

/** Run the part of an example that holds its codec, and return the named functions. */
function codecOf(file: string, end: string, names: string[]): Record<string, (...args: any[]) => any> {
  const text = readFileSync(new URL('../examples/' + file, import.meta.url), 'utf8');
  const part = text.slice(text.search(/\/\/ ── draft-\d+ wire subset/), text.indexOf(end));
  const code = file.endsWith('.ts') ? stripTypeScriptTypes(part) : part;
  return new Function(code + '\nreturn { ' + names.join(', ') + ' };')();
}

const payload = new Uint8Array([1, 2, 3]);
const examples = {
  'browser-subscriber.html': codecOf('browser-subscriber.html', '// ── wave-demo/1', ['encodeSubscribe', 'decodeObject']),
  'server-publisher.ts': codecOf('server-publisher.ts', '/** WebSocket envelope', ['encodeSubscribe', 'decodeObject', 'encodeObject']),
};

describe.each(Object.entries(examples))('%s speaks the draft of the relay', (_file, codec) => {
  it('sends a subscribe request that the relay reads', () => {
    const { payload: body } = relay.parseControl(codec.encodeSubscribe(1n, ['ns'], 't'));
    expect(relay.decodeSubscribe(body)).toMatchObject({ requestId: 1n, trackNamespace: ['ns'], trackName: 't' });
  });

  it('reads an object that the relay sends', () => {
    const sent = { trackAlias: 1n, groupId: 2n, objectId: 5n, status: 0, payload };
    expect(codec.decodeObject(relay.encodeObject(sent))).toMatchObject(sent);
  });
});

it('server-publisher.ts sends an object that the relay reads', () => {
  const sent = examples['server-publisher.ts'].encodeObject(1n, 2n, 5n, payload);
  expect(relay.decodeObject(sent)).toMatchObject({ trackAlias: 1n, groupId: 2n, objectId: 5n, status: 0, payload });
});
