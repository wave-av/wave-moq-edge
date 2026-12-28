/**
 * Driver for a standards-track relay, through the client Cloudflare documents: `moq-pub` and `moq-sub`
 * from cloudflare/moq-rs. The caller installs them; this file never downloads or builds anything.
 *
 * The probe goes in through moq-pub's stdin and comes back on moq-sub's stdout, so both stamps are still
 * taken in this process on one clock. The cost of the two extra processes is part of the measured path.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { scrub } from '../address.ts';
import { MdatReader, fragment, initSegment } from '../fmp4.ts';
import type { PublisherSession, RelayDriver, Session } from '../run.ts';

const STDERR_TAIL_CHARS = 600;
const KILL_AFTER_MS = 2000;

export interface MoqRsOptions {
  publishUrl: string;
  subscribeUrl: string;
  /** Broadcast name; unique per run, so an earlier run's tracks are never read back. */
  name: string;
  fps: number;
  secrets: string[];
  /** Directory holding the two programs. Omit to use PATH. */
  binDir?: string;
}

export function moqRsDriver(o: MoqRsOptions): RelayDriver {
  const launch = (program: string, url: string): Promise<Child> =>
    startChild(o.binDir ? join(o.binDir, program) : program, ['--name', o.name, url], o.secrets);

  return {
    path: 'moq-pub and moq-sub processes (cloudflare/moq-rs), QUIC, the relay',

    async openPublisher(): Promise<PublisherSession> {
      const child = await launch('moq-pub', o.publishUrl);
      child.process.stdout?.resume(); // moq-pub logs each group there; leaving it unread would block it
      const stdin = child.process.stdin!;
      stdin.on('error', () => {}); // EPIPE when moq-pub exits; `closed` reports the reason
      stdin.write(initSegment());
      let seq = 0;
      return { ...child.session, publish: (p) => void stdin.write(fragment(seq++, o.fps, p.objectId === 0, p.payload)) };
    },

    async openSubscriber(_name, onPayload): Promise<Session> {
      const child = await launch('moq-sub', o.subscribeUrl);
      let at = 0;
      const reader = new MdatReader((body) => onPayload(body, at));
      child.process.stdout!.on('data', (chunk: Buffer) => {
        at = performance.now();
        try {
          reader.push(chunk);
        } catch (e) {
          child.fail(`moq-sub output: ${e instanceof Error ? e.message : String(e)}`);
        }
      });
      return child.session;
    },
  };
}

interface Child {
  process: ChildProcess;
  session: Session;
  fail(reason: string): void;
}

/** Only what the programs need. The rest of this environment, tokens included, stays here. */
function childEnv(): NodeJS.ProcessEnv {
  const keep = ['PATH', 'HOME', 'TMPDIR', 'RUST_LOG', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];
  return Object.fromEntries(keep.flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]]])));
}

async function startChild(program: string, args: string[], secrets: string[]): Promise<Child> {
  const child = spawn(program, args, { stdio: ['pipe', 'pipe', 'pipe'], env: childEnv() });
  // If this tool dies first, do not leave the program running.
  const killNow = (): void => void child.kill('SIGKILL');
  process.once('exit', killNow);

  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    // Scrub before trimming, so a cut cannot leave half a token behind.
    stderr = scrub(stderr + chunk.toString('utf8'), secrets).slice(-STDERR_TAIL_CHARS);
  });

  let failure: string | null = null;
  let exited = false;
  const closed = new Promise<string>((resolve) => {
    child.once('close', (code, signal) => {
      exited = true;
      process.off('exit', killNow);
      resolve(failure ?? `${program} exited (${signal ?? `code ${code}`})${stderr ? `: ${stderr.trim()}` : ''}`);
    });
  });

  const stop = (): void => {
    if (exited) return;
    child.kill('SIGTERM');
    setTimeout(() => !exited && child.kill('SIGKILL'), KILL_AFTER_MS).unref();
  };

  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', (e: NodeJS.ErrnoException) => {
      process.off('exit', killNow);
      reject(new Error(e.code === 'ENOENT' ? `${program} not found; see tools/relay-compare/README.md to install it` : e.message));
    });
  });

  return {
    process: child,
    session: {
      closed,
      close: async () => {
        stop();
        await closed;
      },
    },
    fail: (reason) => {
      failure ??= reason;
      stop();
    },
  };
}
