/**
 * Driver for WAVE's relay: MoQ frames over a WebSocket, using the repo's own codec and transport.
 *
 * `connect` is passed in, so the same driver runs against a WebSocket address or the in-process relay.
 */
import {
  MOQ_MSG,
  MOQ_OBJECT_STATUS,
  MOQ_ROLE,
  WS_KIND,
  decodeObject,
  decodeRequestError,
  encodeObject,
  encodePublishNamespace,
  encodeSetup,
  encodeSubscribe,
  parseControl,
  tagFrame,
  untagFrame,
} from '../../../../src/moq-wire.ts';
import type { Transport } from '../../../moq-client/src/transport.ts';
import type { ProbeObject, PublisherSession, RelayDriver, Session } from '../run.ts';

const ACK_TIMEOUT_MS = 10000;

export interface WaveDriverOptions {
  path: string;
  namespace: string;
  track: string;
  connect: (role: 'publish' | 'subscribe') => Promise<Transport>;
}

export function waveDriver(o: WaveDriverOptions): RelayDriver {
  return {
    path: o.path,

    async openPublisher(): Promise<PublisherSession> {
      const t = await o.connect('publish');
      const session = await start(
        t,
        [
          encodeSetup({ role: MOQ_ROLE.PUBLISHER, maxSubscriptions: 0n }),
          encodePublishNamespace({ requestId: 1n, trackNamespace: [o.namespace] }),
        ],
        MOQ_MSG.REQUEST_OK,
        () => {},
      );
      return {
        ...session,
        publish: (p: ProbeObject) =>
          t.send(
            tagFrame(
              WS_KIND.OBJECT,
              encodeObject({
                trackAlias: 1n,
                groupId: BigInt(p.groupId),
                objectId: BigInt(p.objectId),
                status: MOQ_OBJECT_STATUS.NORMAL,
                payload: p.payload,
              }),
            ),
          ),
      };
    },

    async openSubscriber(_name, onPayload): Promise<Session> {
      return start(
        await o.connect('subscribe'),
        [
          encodeSetup({ role: MOQ_ROLE.SUBSCRIBER, maxSubscriptions: 1n }),
          encodeSubscribe({ requestId: 1n, trackNamespace: [o.namespace], trackName: o.track }),
        ],
        MOQ_MSG.SUBSCRIBE_OK,
        onPayload,
      );
    },
  };
}

/** Send the opening messages, read until the relay acknowledges them, and keep reading after that. */
async function start(
  t: Transport,
  opening: Uint8Array[],
  ack: number,
  onPayload: (bytes: Uint8Array, at: number) => void,
): Promise<Session> {
  let settleAck!: (error: Error | null) => void;
  const acked = new Promise<Error | null>((r) => {
    settleAck = r;
  });

  const read = async (): Promise<string> => {
    for (;;) {
      const frame = await t.receive();
      const at = performance.now();
      if (frame === null) {
        const { code, reason } = await t.closeInfo;
        return `relay closed the socket (code ${code}${reason ? `, ${reason}` : ''})`;
      }
      const { kind, body } = untagFrame(frame);
      if (kind === WS_KIND.OBJECT) {
        onPayload(decodeObject(body).payload, at);
        continue;
      }
      const { type, payload } = parseControl(body);
      if (type === ack) settleAck(null);
      if (type === MOQ_MSG.REQUEST_ERROR) {
        const e = decodeRequestError(payload);
        return `REQUEST_ERROR 0x${e.errorCode.toString(16)} ${e.reason}`;
      }
      if (type === MOQ_MSG.GOAWAY) return 'relay sent GOAWAY';
    }
  };
  const closed = read().catch((e: unknown) => `unreadable frame: ${e instanceof Error ? e.message : String(e)}`);
  void closed.then((why) => settleAck(new Error(why)));

  for (const message of opening) t.send(tagFrame(WS_KIND.CONTROL, message));
  const timer = setTimeout(() => settleAck(new Error(`no acknowledgement within ${ACK_TIMEOUT_MS} ms`)), ACK_TIMEOUT_MS);
  const failure = await acked;
  clearTimeout(timer);
  if (failure) {
    t.close();
    throw failure;
  }
  return { closed, close: async () => t.close() };
}
