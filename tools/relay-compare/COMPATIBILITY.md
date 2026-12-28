# WAVE's MoQ relay against Cloudflare's: compatibility

**They do not interoperate today.** Two separate things stop them, and fixing one leaves the other:

1. **Transport.** WAVE carries MoQ messages inside WebSocket frames, with its own one-byte tag and its own object layout. Cloudflare's client connects over QUIC or WebTransport and uses the layouts in the draft.
2. **Draft.** WAVE speaks draft-20. Cloudflare serves drafts 18, 16 and 14, and says a client's draft must match its endpoint.

Everything here was read from source or documentation. No client was connected to Cloudflare's relay.

Sources, as read on 2026-12-23:

- WAVE: this repo at [`4e88630f`][wave].
- Cloudflare: [overview][cf], [feature matrix][fm] and [API guide][api], read from the pages' source in `cloudflare/cloudflare-docs` at [`2a6ef7a6`][cfsrc]. The rendered pages were not opened.
- Cloudflare's billing unit: the [RealtimeKit pricing page][price], from its source at [`434ad442`][pricesrc], read on 2026-12-24.
- Cloudflare's client: [`cloudflare/moq-rs`][rs], branch `draft-18-dev` at `14f2eb11`.

"Not documented" means those pages do not say. It does not mean the feature is missing.

## Transport and version

| | WAVE | Cloudflare | Compatible |
| --- | --- | --- | --- |
| Transport | WebSocket only: [no WebTransport server API in Workers][do10], [`WebSocketPair`][do282] | Client README: raw QUIC, and WebTransport over HTTP/3 ([moq-rs][rs]) | No |
| Framing | A [tag byte][wire354] before every message | As [draft-18][rs] defines | No |
| Object layout | [Repo-specific][obj129]: explicit object id, status and payload length | As [draft-18][rs] defines | No |
| Draft in use | [20][wire37] | [18 recommended; 16 and 14 kept for existing clients][cf] | No |
| Draft choice | [Lists 20 down to 7][toml61], but only the draft-20 codec exists, so the list is informational | [One endpoint per draft; the client must match it][fm] | No |

## Features

Cloudflare's column is draft-18 unless it says otherwise.

| Feature | WAVE | Cloudflare |
| --- | --- | --- |
| Publish a namespace or track | [Yes][r129], [yes][r137] | [Yes, yes][fm] |
| Subscribe | [Yes][r147]; a filter relative to the newest object is [refused][r155] | [Yes][fm]; filters not documented |
| Discover namespaces | [Acknowledged only][r173]; no matches are streamed | [`SUBSCRIBE_NAMESPACE`, `NAMESPACE`][fm] |
| Subscribe to every track under a prefix | [No][wire67] | [`SUBSCRIBE_TRACKS`][fm] |
| Fetch past objects | [Yes, from the relay's own cache][r190] | [Yes, forwarded to the publisher][fm], which must keep the objects. Not on drafts 16 and 14 |
| Track status | [Yes][r180] | [Yes][fm] |
| Change a live subscription | [`REQUEST_UPDATE`][r201], including pausing and resuming with [`FORWARD`][filter139] | Not documented for the hosted draft-18 relay. Cloudflare's [moq-rs library][rs] supports `REQUEST_UPDATE` only for `NEW_GROUP_REQUEST`, not for other parameters such as `FORWARD`. [Not on 16 and 14][fm] |
| `GOAWAY` | [Accepted and ignored][r196] | Not documented for 18. [Not on 16 and 14][fm] |
| Replay to a late joiner | [The last 3 groups][toml105] | Not documented |
| Slow subscriber | [Drops objects past an 8 MiB send buffer][do419], but only where the runtime reports `bufferedAmount`. Read from source, not measured | Not documented |

## Operations

| | WAVE | Cloudflare |
| --- | --- | --- |
| Subscriber limit | Configured per track: [10,000 in production][toml62], [1,000 in staging][toml168]. These are settings, not measured capacity | Not documented |
| Fan-out | One Durable Object per track, so one location serves every viewer of it | Not documented on these pages |
| Viewer access | [Signed token][join16] for one track, valid for [at most 120 s][join31] and checked when the viewer connects. It names an organisation, a track and scopes, not a viewer | [Tokens in the URL path, at most 10 per relay][api], valid for [up to a year][api]. The docs warn they [appear in server access logs][cf]. In-band authentication is planned |
| Status and price | Our own; runs on our Workers account | [Beta; free during the beta][cf]. [Usage is measured in GB of egress][price], with no rate given for the relay. Service level and general availability date not documented |

The token limit matters for large audiences: with at most 10 per relay, many viewers would have to share each one. WAVE's relay checks a token's signature rather than a list, so it sets no limit on how many are issued. Ending one connected viewer's session is not compared here.

## What it would take to use Cloudflare's relay

- A draft-18 QUIC or WebTransport publisher and player. WAVE's draft-20 WebSocket client cannot be pointed at it.
- A way to admit a large audience with at most 10 tokens per relay. The pages above do not describe one.
- A replacement for whatever depends on WAVE's own relay seeing the traffic, such as usage metering and recording.

[wave]: https://github.com/wave-av/wave-moq-edge/tree/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb
[cf]: https://developers.cloudflare.com/moq/
[fm]: https://developers.cloudflare.com/moq/feature-matrix/
[api]: https://developers.cloudflare.com/moq/use-the-api/
[cfsrc]: https://github.com/cloudflare/cloudflare-docs/tree/2a6ef7a61fe2efc78971fa497438526117ef849c/src/content/docs/moq
[price]: https://developers.cloudflare.com/realtime/realtimekit/platform/pricing/
[pricesrc]: https://github.com/cloudflare/cloudflare-docs/blob/434ad44206263b4782d6b773e0ee224f55be7214/src/content/docs/realtime/realtimekit/platform/pricing.mdx
[rs]: https://github.com/cloudflare/moq-rs/blob/14f2eb11da41355d6d8753a6551d912895da4475/README.md
[do10]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/moq-session-do.ts#L10
[do282]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/moq-session-do.ts#L282
[do419]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/moq-session-do.ts#L419
[wire37]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/src/moq-wire.ts#L37
[wire67]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/src/moq-wire.ts#L67-L70
[wire354]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/src/moq-wire.ts#L354
[obj129]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/src/moq-wire-object.ts#L129-L131
[r129]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/src/moq-relay.ts#L129
[r137]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/src/moq-relay.ts#L137
[r147]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/src/moq-relay.ts#L147
[r155]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/src/moq-relay.ts#L155-L159
[r173]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/src/moq-relay.ts#L173
[r180]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/src/moq-relay.ts#L180
[r190]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/src/moq-relay.ts#L190
[r196]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/src/moq-relay.ts#L196
[r201]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/src/moq-relay.ts#L201
[filter139]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/src/moq-relay-filter.ts#L139
[toml61]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/wrangler.toml#L61
[toml62]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/wrangler.toml#L62
[toml105]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/wrangler.toml#L105
[toml168]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/wrangler.toml#L168
[join16]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/src/moq-join-token.ts#L16
[join31]: https://github.com/wave-av/wave-moq-edge/blob/4e88630f0b0fb78f4892d83bd3fa12bf8cb1c0cb/src/moq-join-token.ts#L31
