# Roadmap and progress

Update this file in the same change that completes or reshapes an item. Decisions behind the items are in [architecture.md](architecture.md).

## M0: Scaffold (done, 2026-10-29)

- [x] Local repository with 5chan's stack: React 19, Vite, Zustand, React Router, bitsocial-react-hooks, i18next, oxlint, oxfmt, Vitest, Agentation, React Doctor, Knip
- [x] AI workflow ported from 5chan: shared skills and roles, generated harness files, `agent:verify`, Playwright session lock, module boundary check
- [x] Discourse structure themed with bitsocial-web elements: frosted header, sections sidebar and drawer, categories tables, topic lists with Latest/New/Top, flat topic pages in glass panels, light and dark themes
- [x] Draft section taxonomy with colors and suggested flairs ([sections.md](sections.md))
- [x] Read any community by address, live over P2P in the browser
- [x] Docs: README, architecture, sections, roadmap, PRODUCT, DESIGN
- [x] Generated banners for the home page and every section
- [x] Header search bar and search page (`/search`) with `tag:`, `section:` and `community:` tokens; tags open a scoped search
- [x] Home banner from the bitsocialnet/assets polygon mesh; default person-icon avatar
- [x] Light-mode banners and banner text; an opaque default-avatar circle in light mode
- [x] Inbox button and placeholder page (`/inbox`)
- [x] In-forum "How sections work" page (`/about/sections`)
- [x] Profile button and profile page UI (`/profile`): active account, its posts, and a placeholder card for the profile node

## M1: Readable forum

- [ ] Create a community for each section, configured as in [sections.md](sections.md), and list it as the section's candidate
- [ ] Decide who moderates each section and add them as community roles
- [ ] A Latest view across all sections (a CommunityList of section winners, or the winners from the section data)
- [ ] Render markdown in posts, with quotes (`quotedCids`) shown as Discourse-style quote blocks
- [ ] Author pages from the `previousCommentCid` chain (`/u/:address/c/:cid`), as in Seedit
- [ ] Port 5chan's and Seedit's browser P2P settings (`p2p-browser-config`) instead of the hooks' defaults
- [ ] PWA and version metadata, as in 5chan
- [ ] Full-text search through a search provider instead of filtering loaded feed pages (see [architecture.md](architecture.md#search))

## M2: Posting

- [x] Use BSIP-26 sign-up, login, verification, recovery, credential changes and deletion with the same account service as Seedit
- [x] Import and export a bare account key and publish to an independently hosted profile
- [ ] Import an exported Bitsocial account file
- [ ] New topic with a flair picker that follows the community's `requirePostFlairs`
- [ ] Reply and quote-reply, edit and delete
- [ ] Challenge UI for each section's anti-spam challenges
- [ ] Moderator tools: pin, lock, remove, flair edits
- [ ] Inbox notifications (replies to the account's comments via bitsocial-react-hooks' `useNotifications`)

## M3: Directories

- [ ] At launch, move candidates to `bitsocialnet/lists` as `forum-directories/`, with revisions, and read them in the client
- [ ] Section voting with `@bitsocial/pubsub-voting` once the voter credential is decided

## M4: Profiles

- [ ] Desktop build (Electron, as in 5chan) whose built-in node hosts the user's profile community
- [x] Provision a Forge-hosted profile at sign-up and restore the same identity on another device at login
- [x] Move the profile address to a personal BSIP-17 node by rotating its minter
- [ ] Copy previous profile posts to a replacement node
- [x] Create a Forge-hosted author community from the profile page and reopen it at the account's address
- [ ] Create the profile on the desktop node when the user chooses their own node
- [x] Read signed posts saved by Seedit on the shared profile and at the author community address
- [ ] Dedicated `/u/:name` profile routes

## M5: Launch

- [x] Create `bitsocialnet/bitsocial-forum` as a private GitHub repository (2026-10-31)
- [x] Make the repository public
- [ ] `forum.bitsocial.net`: Cloudflare DNS and a Vercel project that deploys only from releases
- [ ] PR review bots for the repository (Claude, Codex, CodeRabbit)
- [ ] Announce the launch on Telegram and Twitter
- [ ] Add Bitsocial Forum to the apps directory on bitsocial.net

## Open questions

- **Voter credential for section voting.** Reuse the 5chan Pass, or a separate non-transferable forum pass? pubsub-voting does not support token-weighted (BSO) voting yet.
- **Section moderators.** Who runs each section's community at launch, and how a project's maintainers get roles.
- **Announcements policy.** Owner-only topics with open replies, or fully owner-only?
- **Starting snapshot.** Ship the section list as a signed CommunityList CID as well as source data?
- **Translations.** English only for now; when to add locales.
