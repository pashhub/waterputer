# Waterputer

A tablet-friendly recreation of the Waterputer pipe puzzle, built with Muse.

Water pours from spouts over each column into a grid of boxes joined by
pipe pieces — each top-row box fills straight from its column's spout,
and a blocked spout spills into the flood. Rotate and rearrange the
pieces so water reaches and fills every box before leaked water pooling
at the bottom rises to the top.

## ▶ Play now

**https://pashhub.github.io/waterputer/**

That link works once GitHub Pages is switched on for this repo (one time,
about 30 seconds):

1. Open this repo on GitHub → **Settings** → **Pages**
2. Under "Build and deployment", set **Source** to **Deploy from a branch**
3. Pick branch **main** and folder **/ (root)**, then **Save**

Wait a minute, then open the link above — on a tablet, add it to the home
screen for a full-screen game. The game is a single self-contained
`index.html`, so it also works offline after the first load.

## Launch it locally from the code

No build step and no server needed — the whole game is in `index.html`:

```sh
git clone https://github.com/pashhub/waterputer.git
cd waterputer
open index.html        # macOS; on Linux use xdg-open, on Windows just double-click it
```

Or serve it (nicer on a tablet on the same Wi-Fi):

```sh
python3 -m http.server 8000
# then open http://localhost:8000/  (or http://<this-computer's-IP>:8000/ on the tablet)
```

You can also just download `index.html` by itself and open it in any
browser — it plays fully offline. Progress (level, score, high score) is
saved in the browser's local storage.

## Levels

Levels get harder as you go: boards grow (level 1 is 3×4, up to 8×9),
the flood rises faster, and pieces start more scrambled. The **☰ Levels**
menu lists levels 1–20, all unlocked — tap any level to play it right
away without passing the earlier ones. Jumping around keeps your saved
progress and best score.

## Controls

- Tap a pipe piece to rotate it
- Hold a piece to rotate it back
- Swipe a piece toward a neighbor to swap places
- Spin a two-by-two block of pieces

## Options

- Water-rise speed: Relaxed, Normal, or Fast, plus a slider
- No-flood practice mode

## Source layout

- `index.html` — the standalone playable game (everything inline)
- `client/` — the game UI source (TypeScript/React)
- `server/` — saved game progress actions (Muse runtime)
- `drizzle/` — database migrations for saved progress
- `scripts/build-standalone.mjs` — rebuilds `index.html` from `client/`
  with Bun, shimming the Muse server save to browser local storage:
  `bun scripts/build-standalone.mjs` (needs the client dependencies in
  `node_modules`; set `DEPS_DIR` if they live elsewhere)

Note: the full `client/` + `server/` source runs inside the Muse space
runtime (it depends on `@hatch/space-sdk`, which isn't on npm, so a plain
`bun install` outside Muse will fail). For playing anywhere else, use
`index.html` as above — same game, progress saved in the browser instead
of on the server.

This repository contains the app source only; no saved game data is included.
