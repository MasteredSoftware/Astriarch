# Astriarch - Ruler of the stars

Astriarch Ruler of the Stars, Space Strategy Game
http://www.astriarch.com/


## Overview

Astriarch - Ruler of the Stars is a real-time, Multi-player Space Strategy Game.
Build planetary improvements and star ships to capture planets and defeat your enemies.
Your ultimate goal is to become the master of the known universe, and earn the title of Astriarch!

## Background

Development started in 2010 by [Mastered Software](http://www.masteredsoftware.com/), Astriarch combines aspects of other classic space strategy games such as [Master of Orion 2](http://en.wikipedia.org/wiki/Master_of_Orion_II:_Battle_at_Antares) (MOO2), [Stellar Conflict](http://hol.abime.net/3427) (1987 Amiga), and [Star Control](http://en.wikipedia.org/wiki/Star_Control).


Currently Astriarch is realeased as a free casual web game. Planned future enhancements include the ability to research Carriers and planetary improvements like warp gates, defensive cannons, as well as galaxy special items and events.


The name Astriarch comes from the Ancient Greek words for star ([ắstron](http://en.wiktionary.org/wiki/%E1%BC%84%CF%83%CF%84%CF%81%CE%BF%CE%BD#Ancient_Greek)) and ruler ([arkhos](http://en.wiktionary.org/wiki/%E1%BC%80%CF%81%CF%87%CF%8C%CF%82))


## Quickstart

`docker-compose up`

Then visit the frontend at:

`http://localhost:3000`


Database only:

`docker-compose up -d mongodb`


Run Frontend and Backend by navigating to the proper directory and run:

`pnpm run dev`

then visit `http://localhost:5173`

## LAN Party

To play with friends on the same network, one machine hosts the game with Docker and everyone else plays in their browser. No code or config changes are needed.

1. On the host machine, start everything (add `--build` after pulling new code):

   `docker-compose up -d --build`

2. Find the host's local IP address:
   - macOS: `ipconfig getifaddr en0`
   - Linux: `hostname -I`
   - Windows: `ipconfig` (look for the IPv4 Address)

3. Everyone, including the host, opens `http://<host-ip>:3000`, for example `http://192.168.1.124:3000`.

The frontend container's nginx forwards `/api` and `/ws` to the backend, so browsers only need port `3000` on the host. If other machines can't connect, check that the host's firewall allows incoming connections on port `3000`; on macOS, allow Docker when it asks.

## E2E Testing

Playwright end-to-end tests live in the frontend workspace and run against a real frontend + backend + MongoDB stack.

Prerequisites:

- Node.js 22.22+ (or 24.11+), required by SvelteKit 3 and the frontend toolchain
- `pnpm install`
- `npx playwright install chromium`
- MongoDB running locally (`docker-compose up -d mongodb`)

Run the suite:

- `pnpm --filter astriarch-frontend test:e2e`
- `pnpm --filter astriarch-frontend test:e2e:headed`
- `pnpm --filter astriarch-frontend test:e2e:ui`

Notes:

- The Playwright config starts a dedicated test backend on port `8002` and frontend on port `4173`.
- Test cleanup is performed via a test-only backend endpoint (`/api/test/cleanup`) that is enabled only when `NODE_ENV=test`.
- Add new scenarios under `apps/astriarch-frontend/e2e/scenarios` and reuse fixtures/helpers from `apps/astriarch-frontend/e2e/fixtures` and `apps/astriarch-frontend/e2e/helpers`.


## DevOps Notes

Backup and restore:
```bash
mongodump --uri="mongodb+srv://<full-connection-string>" --out="./production_dump"
```

```bash
mongorestore --uri="mongodb://localhost:27017" ./production_dump
```

## Credits

Astriarch - Ruler of the Stars, space strategy game designed and developed by [Mastered Software](http://www.masteredsoftware.com/), music by Resonant.

## License

This version of Astriarch - Ruler of the Stars is released under the MIT License.
