# Waterputer

A tablet-friendly recreation of the Waterputer pipe puzzle, built with Muse.

Water pours in from the top into a grid of boxes joined by pipe pieces.
Rotate and rearrange the pieces so water reaches and fills every box
before leaked water pooling at the bottom rises to the top.

## Controls

- Tap a pipe piece to rotate it
- Hold a piece to rotate it back
- Swipe a piece toward a neighbor to swap places
- Spin a two-by-two block of pieces

## Options

- Water-rise speed: Relaxed, Normal, or Fast, plus a slider
- No-flood practice mode

## Source layout

- `client/` — the game UI (TypeScript/React)
- `server/` — saved game progress actions
- `drizzle/` — database migrations for saved progress

This repository contains the app source only; no saved game data is included.
