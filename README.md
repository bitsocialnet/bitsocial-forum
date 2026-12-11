# Bitsocial Forum

The official forum for Bitsocial projects, and the third Bitsocial client after [Seedit](https://github.com/bitsocialnet/seedit) and [5chan](https://github.com/bitsocialnet/5chan). It will be served at `forum.bitsocial.net`.

Bitsocial discussion is currently split across Telegram, Twitter and GitHub. The forum gives every major project a section of its own, in a client that works like Bitsocial's other apps: serverless, with no global admins, and with content loaded peer-to-peer in the browser.

> **Status: private prerelease.** The forum reads Bitsocial communities and supports creating a Forge-hosted profile. Posting, public author pages and section communities are still in development. Progress is tracked in [docs/roadmap.md](docs/roadmap.md).

## How sections work

The forum is not one community. Each section (`/bso`, `/pkc`, `/5chan`, ...) is a [directory](https://docs.bitsocial.net/directories): a topic name that communities compete for. A section opens whichever community currently ranks first for it, and that community's own moderators run it. If a section's community goes away or is run badly, another community can take the section over without anyone's permission, the same way Seedit's and 5chan's directories work.

- The client decides which sections exist. The draft list is in [docs/sections.md](docs/sections.md).
- Communities decide what happens inside a section. Flairs label topics by project and type.
- Topic links always use the community's exact address, so they keep working if a section changes hands.

The reasoning behind this, and the other design decisions, is in [docs/architecture.md](docs/architecture.md).

## Stack

React 19, TypeScript, Vite, Zustand, React Router (hash routing), [`@bitsocial/bitsocial-react-hooks`](https://github.com/bitsocialnet/bitsocial-react-hooks) over pkc-js, i18next, Tailwind CSS, oxlint, oxfmt and Vitest. The interface has Discourse's forum structure, themed with bitsocial-web's design elements; see [DESIGN.md](DESIGN.md).

## Development

Requires Node 22 (see `.nvmrc`) and Corepack.

```sh
corepack yarn install
corepack yarn start
```

`yarn start` serves the app at `https://bitsocial-forum.localhost` through Portless. Use `PORTLESS=0 yarn start` to run Vite directly.

To enable Bitsocial email and password sign-in, set `VITE_FORGE_RPC_URL` in `.env.local` to a Forge instance with app-account support and restart Vite. Use Seedit's Forge instance to share accounts between the apps. Configure the Forum page's exact origin in the host's `FORGE_APP_ACCOUNT_ORIGINS`. A local instance can use `ws://127.0.0.1:9876`. Remote instances use `wss://`. If the host requires Turnstile, set `VITE_FORGE_RPC_TURNSTILE_SITEKEY` to its public site key.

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
