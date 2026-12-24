# relay-compare

Should Cloudflare's own MoQ relay carry WAVE's large live audiences? This tool measures one relay at a time with the same synthetic stream, so the two can be compared. It is separate from the Worker and is never deployed.

- [COMPATIBILITY.md](COMPATIBILITY.md): what each relay supports, with sources.
- [Recommendation](#recommendation): keep ours, for now.

## Run it

Use Node 22.15 or later in the 22 line. Node 26 removed the flag this repo's tools start with.

**WAVE's relay code, in this process.** No network and no Cloudflare runtime:

```sh
npm run bench:relay-compare -- --relay in-process --subscribers 100 --scheduler
```

`--scheduler` turns on the deadline scheduler, as production does.

**WAVE's Worker, on this machine.** In one terminal, then another:

```sh
npx wrangler dev --port 8787 --var MOQ_DEADLINE_SCHEDULER_ENABLED:1
npm run bench:relay-compare -- --relay ws://127.0.0.1:8787 --subscribers 100
```

Without `--var` the deadline scheduler is off, unlike production, and the delay leaves out what the scheduler adds (about 32 ms in the [runs below](#results-so-far)). The report cannot see how the Worker was started, so keep the command with the result.

A local run still differs from production. Join tokens are not checked and a track takes 1,000 viewers. The relay's rule for slow viewers, dropping objects past an 8 MiB send buffer, never applies, because the Workers runtime this repo locks (workerd 1.20260526.1) does not report how full that buffer is.

**A WAVE relay on another machine.** Use only one you may put load on, such as staging:

```sh
npm run bench:relay-compare -- --relay wss://<relay host> --allow-remote \
  --namespace <namespace> --track <track> --subscribers 100
```

If that relay checks join tokens, set `RELAY_PUBLISH_TOKEN` and `RELAY_SUBSCRIBE_TOKEN` to tokens for the same namespace and track. They last at most 120 s and are checked on connecting, so get them just before the run. The last viewer connects after a 2 s warm-up plus 50 ms per viewer.

**Cloudflare's relay.** It needs a relay on your account and its two tokens, and Cloudflare's client built from its draft-18 branch:

```sh
git clone --branch draft-18-dev https://github.com/cloudflare/moq-rs
cd moq-rs && git checkout 14f2eb11da41355d6d8753a6551d912895da4475
cargo build --release -p moq-pub -p moq-sub
```

Set `RELAY_PUBLISH_TOKEN` and `RELAY_SUBSCRIBE_TOKEN` in the environment, then, from this repo:

```sh
npm run bench:relay-compare -- --relay https://draft-18.cloudflare.mediaoverquic.com \
  --allow-remote --subscribers 10 --moq-bin-dir <path to moq-rs>/target/release
```

moq-rs accepts its token only as part of an address on its command line, so other users of the same machine can see it in `ps` during a run. Use short-lived tokens on a machine you do not share.

`--help` lists the other options. The exit code is 0 for a usable result, 1 for a failed or unusable one, 2 for bad arguments.

## What it measures

The publisher starts first. Subscribers then join mid-stream, 50 ms apart, and the measured window opens once they have all joined or timed out.

| Figure | Meaning |
| --- | --- |
| startup | From asking to join until the first object that starts a group, the earliest a player could show a picture. Includes connecting |
| delay | From publisher send to subscriber receive, for each object sent in the window and not counted as lost |
| lost | Objects sent in the window that a subscriber had not received 2 s after publishing stopped, including at the end or in whole missing groups. The report prints this cutoff |

So "lost" can mean late rather than dropped: a relay more than 2 s behind shows losses here even if it would deliver every object in the end, and its delay figures leave those objects out. Read the two together.

One process stamps both ends with one monotonic clock, so there is no clock offset to correct. The publisher and subscribers therefore cannot be on different machines.

The run is marked **not usable** if an object seems to arrive before it was sent, if a subscriber never joined, or if the publisher fell more than one object interval behind, which means this machine was the limit. Loss does not make a run unusable, since loss is a result.

**This tool cannot measure how many viewers a relay can serve.** `--subscribers` stops at 1,000, and one machine has to publish the stream and receive every copy. In the 1,000-subscriber run below, that machine was the limit.

## Comparing two runs fairly

Use the same machine, network, time of day and options, and repeat each run several times. Even then the reports compare whole paths, not relays alone:

- WAVE is reached over WebSocket from this process. Cloudflare is reached over QUIC through one `moq-pub` and one `moq-sub` process per subscriber, which costs more local CPU. Check the publisher line before trusting a large run.
- `moq-sub` reads groups in order, so objects it skips when slow count as lost even if the relay sent them.
- `moq-sub` first downloads the stream's header, which is part of its startup time. Whether Cloudflare's relay gives that header to a viewer who joins late is untested. If it does not, every subscriber will report `no group start`.
- Every subscriber shares the publisher's location. Viewers far away, where a wide network should help most, are not measured.

## Results so far

Only the in-process runs were possible. They measure WAVE's relay code and nothing else, so **do not set them against a networked relay**. Taken on 2026-12-23 on an Apple M1 Ultra, Node 22.23.4, at the default 30 objects/s of 4,000 bytes for 10 s. The machine was heavily loaded by other work (load average about 95). Each range covers three runs.

| Subscribers | Scheduler | Startup p50 | Delay p50 | Delay p95 | Lost |
| --- | --- | --- | --- | --- | --- |
| 10 | off | 0.79 to 8.05 ms | 0.30 to 0.49 ms | 1.24 to 17.58 ms | 0 |
| 10 | on | 0.51 to 0.70 ms | 31.81 to 32.04 ms | 36.77 to 48.56 ms | 0 |
| 100 | off | 0.30 to 0.43 ms | 0.44 to 0.48 ms | 1.51 to 1.81 ms | 0 |
| 100 | on | 0.37 to 0.47 ms | 32.25 to 32.38 ms | 37.15 to 38.50 ms | 0 |

One run at 1,000 subscribers was marked not usable: the publisher ran 267 ms late, so the machine was the limit and it says nothing about the relay's capacity.

What this does show: the deadline scheduler, which production turns on, adds about 32 ms to every object of a steady single-track stream like this one. Its hold limit is 30 ms.

Not run: `wrangler dev`, because the environment this was built in cannot open a local port, and Cloudflare's relay, because WAVE has none and creating one was out of scope.

## Recommendation

**Keep our relay for now, and run the comparison once a draft-18 client is worth building for its own sake.** Cloudflare's relay cannot serve WAVE's current clients. It is in beta, the pages read give no subscriber limit, service level or rate, and it allows at most 10 access tokens per relay, which a large audience would have to share. These are reasons not to move yet, not evidence that our relay performs better: Cloudflare's has not been measured, and nor has how many viewers ours can serve.

Its later cost can be modelled but not priced. [Cloudflare's docs](https://developers.cloudflare.com/realtime/realtimekit/platform/pricing/) say MoQ Relay usage is measured in GB of egress, and give no rate for it.

What would change it:

- **Towards adopting:** WAVE ships a QUIC or WebTransport client on a draft Cloudflare serves; Cloudflare documents its limits, a rate and a way to admit a large audience; and measurements show equal or better delay and loss at the audience size needed. This tool can supply those measurements only for small audiences.
- **Sooner:** one track needs more viewers than a single Durable Object can serve. That number is unknown: the 10,000 in production is a setting. Measuring it is the most useful next step and does not depend on Cloudflare's beta, but this tool cannot do it as is. It needs a staging relay with its limit raised above today's 1,000, and a harness that spreads viewers over several machines.
- **Towards dropping the idea:** that measurement shows our relay, or several of them in a tree, comfortably covers the audiences planned.
