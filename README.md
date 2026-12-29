<h1 align="center">
  <img src="public/logo-small.png" alt="" width="40" align="top">
  Bitsocial Forum
</h1>

<p align="center">
  A place to discuss the projects behind Bitsocial.<br>
  <a href="#development">Run locally</a> · <a href="docs/sections.md">Browse sections</a> · <a href="docs/roadmap.md">Roadmap</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/sections.png">
  <img src="docs/screenshots/sections-light.png" alt="Bitsocial Forum’s home page with the project sidebar and section directory" width="100%">
</picture>

Bitsocial Forum is the official forum for Bitsocial projects. It reads the same peer-to-peer communities as [Seedit](https://github.com/bitsocialnet/seedit) and [5chan](https://github.com/bitsocialnet/5chan), with a forum view for browsing topics and following discussions.

> **Public prerelease.** You can read communities and create a Forge-hosted profile. Posting, public author pages and the communities behind the sections are still in development. The planned home is `forum.bitsocial.net`.

## One discussion, two clients

Open `#/c/askseedit.bso` in a [local build](#development) to browse AskSeedit. Choose **Pancakes or waffles?** and you’ll see the same question and reply you can [read in Seedit](https://seedit.app/#/s/askseedit.bso/comments/QmVZ62VuHYXavTwe9UN2kSMGy9SxxvYDn6jBfg4FpRPrfi).

![AskSeedit topics ordered by recent activity](docs/screenshots/topics.png)

![The Pancakes or waffles? discussion and its reply in Bitsocial Forum](docs/screenshots/discussion.png)

_The topic list and thread show live data from AskSeedit, captured in December 2026. The discussion is also on [Seedit Archive](https://seeditarchive.org/c/QmVZ62VuHYXavTwe9UN2kSMGy9SxxvYDn6jBfg4FpRPrfi)._

## How sections work

The forum is not one community. Each section (`/bso`, `/pkc`, `/5chan`, ...) is a [directory](https://docs.bitsocial.net/directories): a topic name that communities compete for. A section opens whichever community currently ranks first for it, and that community's own moderators run it. If a section's community goes away or is run badly, another community can take the section over without anyone's permission, the same way Seedit's and 5chan's directories work.

- The client decides which sections exist. The draft list is in [docs/sections.md](docs/sections.md).
- Communities decide what happens inside a section. Flairs label topics by project and type.
- Topic links always use the community's exact address, so they keep working if a section changes hands.

The reasoning behind this, and the other design decisions, is in [docs/architecture.md](docs/architecture.md).

## Stack

React 19, TypeScript, Vite, Zustand, React Router (hash routing), [`@bitsocial/bitsocial-react-hooks`](https://github.com/bitsocialnet/bitsocial-react-hooks) over pkc-js, i18next, Tailwind CSS, oxlint, oxfmt and Vitest. The interface has Discourse's forum structure, themed with bitsocial-web's design elements; see [DESIGN.md](DESIGN.md).

## Development

Use Node 24.24.0 and Corepack for local HTTPS development. Portless requires Node 24 or newer. With Node 22.24.0 from `.nvmrc`, use `PORTLESS=0 yarn start` to run Vite directly.

```sh
corepack yarn install
corepack yarn start
```

`yarn start` serves the app at `https://bitsocial-forum.localhost` through Portless.

Installing Portless leaves an existing proxy running with its old network settings. Once the shared proxy is idle, run `yarn portless proxy stop`, then `yarn start`. The updated proxy listens on loopback by default.

Accounts use Forge RPC (`wss://rpc.bitsocialforge.com`), the default every Bitsocial app shares through [`@bitsocial/account-client`](https://github.com/bitsocialnet/account-client), so one email and password restore the same identity in all of them. To use another BSIP-26 service, set `VITE_FORGE_RPC_URL` in `.env.local` to its WebSocket origin and restart Vite. For local tests use `ws://127.0.0.1:9876`. For remote services use `wss://`. Set it to `off` for a build without a default service; people can still name one themselves. Configure the Forum page’s origin in Forge's `FORGE_APP_ACCOUNT_ORIGINS`. Discovery supplies the API, optional hosting node and any Turnstile site key. You can choose another service by host name in the login dialog.

Under Profile you can save a bare key backup, change your login, or select your own node. A backup key restores your identity without a service. Keep it private. Moving an existing profile to another node preserves its address and does not copy previous posts.

**Restoring an older account?** Keep a full account backup before switching devices. A login or bare key restores the signer but carries no wallet history. On a new device the built-in ETH address can differ from a legacy address. Check the address before using it. Signing in to an existing local account preserves its saved wallet.

Sign-up creates a hosted profile. Existing users can log in with their Seedit credentials to open the same profile. The profile page includes logout and a retry if hosting did not finish.

| Command | What it does |
|---|---|
| `yarn build` | Production build into `build/` |
| `yarn test` | Vitest (pkc-js is mocked, so tests never reach the network) |
| `yarn lint` | oxlint plus the `src/` module boundary check |
| `yarn type-check` | TypeScript |
| `yarn agent:verify` | Lint, type-check, tests and build in one pass, plus advisory Knip |

Any community can be opened by address while sections have no communities yet, for example `/#/c/askseedit.bso`.

Agents working in this repo follow [AGENTS.md](AGENTS.md).

## Docs

- [docs/architecture.md](docs/architecture.md): decisions and their reasons
- [docs/sections.md](docs/sections.md): the section taxonomy draft
- [docs/roadmap.md](docs/roadmap.md): milestones, progress and open questions
- [PRODUCT.md](PRODUCT.md) and [DESIGN.md](DESIGN.md): product and design references

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
