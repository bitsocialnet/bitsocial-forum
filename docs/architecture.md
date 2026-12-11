# Architecture and decisions

This records what the forum is built on and why. Change it when a decision changes, in the same change.

## Sections are directories, not one community

**Decision.** Each forum section is a [directory](https://docs.bitsocial.net/directories): a code such as `bso` or `pkc` that communities compete for. `/:code` opens the highest-ranked candidate community. The forum is never a single community such as `forum.bitsocial.bso`.

**Why.**

- A single community would give the app global admins, which is what Bitsocial is built to avoid. Whoever held that community's key would control the whole forum.
- pkc-js roles, challenges and rules apply to a whole community. One community could not let the pkc-js maintainers moderate only the protocol section, or give Announcements owner-only posting while General stays open. Separate communities per section map moderation to the people who own each project.
- If a section's community goes offline or is badly run, another candidate takes over the code. Losing deletes nothing: the old community keeps its address, topics and subscribers.

A single community was technically possible. `community.flairs.post` with `features.requirePostFlairs` gives fixed sections, and a page sort whose `score` returns `null` for other flairs can publish per-section indexes. It was rejected for the reasons above, and because every section index would regenerate on one node.

**Consequences.**

- Topic and community links always use the community's exact address (`/c/:address/t/:cid`), never the section code, so they survive a change of winner.
- A section page lists the other candidates so competing communities stay visible.
- A view across all sections has to load every section's community. Keeping the number of sections small (about ten) keeps that affordable.

## Client developers choose the section codes

The client hardcodes which section codes exist, the same way 5chan ships `/g/` and `/b/`. That controls the namespace, not what is posted: moderation belongs to each section's community, and anyone can fork the client with different sections. The codes, colors and descriptions live in `src/data/sections.ts`; [sections.md](sections.md) is the human-readable copy.

## How winners are chosen

1. **Now (v1):** candidates are a curated list in `src/data/sections.ts`, highest-ranked first. While the repository is private this is the only option, because `bitsocialnet/lists` is public.
2. **At launch:** move candidates to a `forum-directories/` folder in [bitsocialnet/lists](https://github.com/bitsocialnet/lists), next to `seedit-directories/` and `5chan-directories/`, with a revision number per file like Seedit's. The client reads that file instead of hardcoded candidates.
3. **Later:** rank candidates with [`@bitsocial/pubsub-voting`](https://github.com/bitsocialnet/pubsub-voting), as 5chan's directories do. Its v1 gate supports only non-transferable tokens, one token per vote (the 5chan Pass); token-weighted voting is deferred. Who gets to vote on forum sections is an open question in [roadmap.md](roadmap.md).

## Flairs label topics inside a section

Repositories and thread types are flairs inside a section, not sections of their own. A section's community defines its flair set in `community.flairs.post` and can require one per topic with `features.requirePostFlairs`. The suggested flairs per section are in `src/data/sections.ts`. The client shows flairs as Discourse-style tags.

## Where CommunityList fits

[`CommunityList`](https://github.com/pkcprotocol/pkc-js/blob/master/docs/protocol/community-lists.md) is a signed, immutable list of communities. It is not used for sections: a hardcoded list CID would make its curator decide section membership, any change would need a new CID, and a merged multi-community section would mix moderation teams and leave posters unsure where a topic goes. It fits two other jobs:

- the feed and search across all sections, and
- shipping the starting set of sections and candidates as a signed snapshot, with the curator shown through its `author` field.

## Forum behavior on pkc

- **Latest** is pkc's `active` sort (bump order), **New** is `new`, **Top** is `topAll`.
- Topics are flat and oldest-first, like Discourse. Section communities should set `features.noNestedReplies` and quote with `quotedCids` instead of nesting.
- A section's community should preload the `active` post sort and the `old` reply sort (see pkc-js `page-sorts.md`) so the default views load from the community record.

## Profiles

Every user should have a profile at a clean address such as `/u/someguy.bso`. In pkc-js a profile is an [author community](https://github.com/pkcprotocol/pkc-js/blob/master/docs/protocol/author-communities.md): an ordinary community addressed by the author's own key, where only the owner posts, fed by crossposts of the owner's comments. Seedit's client work for this is [bitsocialnet/seedit#852](https://github.com/bitsocialnet/seedit/issues/852).

- **Bitsocial accounts.** Forum and Seedit use the same Forge email and password protocol. Sign-up associates the local signing key with the account. The browser derives separate authentication and encryption keys from the password and sends Forge an encrypted backup of the signing key. Login restores the signing key locally. Each login gets its own revocable credential.
- **Forge-hosted profiles.** Sign-up provisions an author community at the account's address. The app signs the anchor record locally and Forge operates the minter. If provisioning fails, the signed-in user can retry from the profile page. Browsing alone needs no hosted community.
- **Portability.** The planned desktop and export flows will let a user host the same address on their own node. Public author pages and crossposted history are tracked in the roadmap.

The repository stays private until profiles work through Forge RPC.

## Routing and deployment

- Hash routing, as in Seedit and 5chan, so one static build works at `forum.bitsocial.net`, on IPFS gateways and from `file://`. Vite builds with a relative base.
- Routes: `/` categories, `/:code/:sort?` section, `/c/:address/:sort?` community, `/c/:address/t/:cid` topic, `/profile` the active account, `/about/sections` how sections work, `/search?q=` search. `:sort` is `new` or `top`; Latest has no segment. Sections have no prefix, like 5chan's boards, so a section code can never equal the first segment of another route (`about`, `c`, `inbox`, `profile`, `search`), and a new top-level route has to avoid every published code; a test enforces both.

## Search

Search queries are free text plus `tag:Name` (quoted when it has spaces), `section:code` and `community:address` tokens, as in Discourse's advanced search. A tag clicked anywhere opens a search for it, scoped to the section or community it came from.

Search is client-side for now: it reads the scoped communities' `new` feeds through bitsocial-react-hooks and filters topics whose title or body contains every word and which carry every tag. That only finds topics in pages the client loads, so it gets slower and less complete as sections grow. Full-text search over history needs a search provider, like the ones 5chan reads from `5chan-search-providers.json` in `bitsocialnet/lists`.
- `forum.bitsocial.net` will be a Cloudflare DNS record pointing at a Vercel project. Following 5chan and Seedit, production should deploy only from GitHub releases, not from every push.

## Repository, license and design

- **Separate repository**, not a bitsocial-web workspace. bitsocial-web is public and the forum must stay private for now; the forum is a full pkc client with its own release cycle and, later, a desktop build. A `bitsocial.net` subdomain does not require the monorepo: `hooks.bitsocial.net` is already served from bitsocial-react-hooks.
- **GPL-3.0-or-later**, like Seedit and 5chan. AGPL's network clause adds nothing for a static client whose source is already served to the browser.
- **Design:** Discourse's forum structure, themed with bitsocial-web's design elements. See [../DESIGN.md](../DESIGN.md).
