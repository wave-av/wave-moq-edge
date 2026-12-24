/**
 * Runs WAVE's real relay class inside this process, with no network and no Workers runtime.
 *
 * It drives `MOQSessionDurableObject` from moq-session-do.ts, the class the Worker deploys, through the
 * same public handlers Cloudflare calls (`webSocketMessage`, `webSocketClose`, `alarm`). The sockets
 * and storage are stand-ins, so a run here measures the relay's own code and nothing else: no TLS, no
 * distance, no Durable Object scheduling, no send-buffer pressure, no subscriber cap (that is checked
 * at the WebSocket upgrade, which this skips). It is a floor for WAVE, never a figure to set against a
 * networked relay.
 */
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import ts from 'typescript';
import { MessageQueue, type Transport } from '../../moq-client/src/transport.ts';

/** The part of the Durable Object this file uses. The class itself is typed for the Workers runtime. */
interface RelayObject {
  webSocketMessage(ws: unknown, message: ArrayBuffer): Promise<void>;
  webSocketClose(ws: unknown): Promise<void>;
  alarm(): Promise<void>;
}
export type RelayObjectClass = new (state: unknown, env: unknown) => RelayObject;

export interface InProcessOptions {
  /** Production sets MOQ_DEADLINE_SCHEDULER_ENABLED=1; the code default is off. */
  scheduler: boolean;
}

export interface InProcessRelay {
  connect(): Promise<Transport>;
  close(): void;
}

export function createInProcessRelay(RelayClass: RelayObjectClass, o: InProcessOptions): InProcessRelay {
  const stored = new Map<string, unknown>();
  let alarm: NodeJS.Timeout | undefined;
  const state = {
    id: { toString: () => 'relay-compare' },
    storage: {
      get: async (key: string) => stored.get(key),
      put: async (key: string, value: unknown) => void stored.set(key, value),
      delete: async (key: string) => stored.delete(key),
      setAlarm: async (at: number) => {
        // A Durable Object holds one alarm; setting it again replaces it.
        clearTimeout(alarm);
        alarm = setTimeout(() => void relay.alarm(), Math.max(0, at - Date.now()));
      },
    },
    waitUntil: () => {},
    getWebSockets: () => [],
  };
  // Usage reporting and recording stay off because their settings are absent, as in `wrangler dev`.
  const env = { ENVIRONMENT: 'development', MOQ_CACHED_GROUPS: '3', MOQ_DEADLINE_SCHEDULER_ENABLED: o.scheduler ? '1' : '0' };
  const relay = new RelayClass(state, env);
  let nextId = 0;

  return {
    connect: async () => new InProcessTransport(relay, `session-${++nextId}`),
    close: () => clearTimeout(alarm),
  };
}

class InProcessTransport implements Transport {
  readonly kind = 'websocket' as const;
  readonly alpn = null;
  readonly closeInfo: Promise<{ code: number; reason: string }>;
  private readonly inbound = new MessageQueue();
  private readonly socket: object;
  private readonly relay: RelayObject;
  private end!: (info: { code: number; reason: string }) => void;

  constructor(relay: RelayObject, sessionId: string) {
    this.relay = relay;
    this.closeInfo = new Promise((r) => {
      this.end = r;
    });
    let attachment: unknown = { sessionId, role: 'pending' };
    this.socket = {
      readyState: 1,
      bufferedAmount: 0,
      send: (bytes: Uint8Array) => this.inbound.push(bytes),
      close: () => this.finish(),
      serializeAttachment: (value: unknown) => {
        attachment = value;
      },
      deserializeAttachment: () => attachment,
    };
  }

  send(bytes: Uint8Array): void {
    // A socket hands the relay its own copy of the bytes; do the same here.
    void this.relay.webSocketMessage(this.socket, new Uint8Array(bytes).buffer);
  }

  receive(): Promise<Uint8Array | null> {
    return this.inbound.next();
  }

  close(): void {
    void this.relay.webSocketClose(this.socket);
    this.finish();
  }

  private finish(): void {
    this.inbound.end();
    this.end({ code: 1000, reason: 'closed' });
  }
}

/**
 * Load the relay class under plain Node. The Worker's files rely on two things its bundler does and Node
 * does not: imports without a file extension, and dropping imports that name only types. So resolve the
 * first with `.ts` added, and compile with the repo's TypeScript, which drops the second.
 */
export async function loadRelayClass(): Promise<RelayObjectClass> {
  const root = new URL('../../../', import.meta.url).href;
  const hooks = registerHooks({
    load(url, context, next) {
      if (!url.startsWith(root) || !url.endsWith('.ts') || url.includes('/node_modules/')) return next(url, context);
      const { outputText } = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
        fileName: url,
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      });
      return { format: 'module', source: outputText, shortCircuit: true };
    },
    resolve(specifier, context, next) {
      try {
        return next(specifier, context);
      } catch (e) {
        if (!specifier.startsWith('.')) throw e;
        return next(`${specifier}.ts`, context);
      }
    },
  });
  try {
    // Built at run time so this tool's type-check does not pull in the Workers runtime types.
    const file = `${root}moq-session-do.ts`;
    const mod = (await import(/* @vite-ignore */ file)) as { MOQSessionDurableObject: RelayObjectClass };
    return mod.MOQSessionDurableObject;
  } finally {
    hooks.deregister();
  }
}
