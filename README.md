# Five Up — Online All Fives Dominoes

A real-time online multiplayer **All Fives (Muggins / Five Up)** dominoes game for **2 to 4 players** (with optional smart/casual AI bots and **2v2 partnerships**).

## Features

- **Authoritative Multiplayer Engine (`src/engine.js`)**
  - Classic double-six set (28 tiles) with hidden hands per client (opponents' hands are never sent during active play).
  - Exact **All Fives** open-end scoring on multiples of 5 (`5, 10, 15, 20, ...`).
  - True **4-Way Spinner**: the first double played opens top & bottom arms once both horizontal sides are occupied; exposed doubles count both halves.
  - Drawing from the boneyard until playable (or empty), passing, **Domino!** round wins, and **blocked game** resolution rounded to the nearest 5.
  - Immediate match victory upon reaching the target score.
  - **2v2 Partnerships** (4 players, opposite seats share score).
- **Real-Time Rooms & Reconnect (`src/rooms.js`, `src/server.js`)**
  - Express + WebSocket (`ws`) server with 4-character room codes & shareable invite links (`/?room=ABCD`).
  - Session reconnect tokens automatically restore a player's seat and hand on refresh/disconnect.
  - Leaving mid-match smoothly hands the seat off to a smart AI bot.
  - Host-configurable house rules: Target Score (`100–300`), Tiles per Hand (`Classic / 5 / 7`), `4-Way Spinner`, `2v2 Partnerships`, `Highest Double Opens`, and `10 to Get On Board`.
  - Optional **Mic / Voice Chat** (`public/voice.js`): peer-to-peer WebRTC mesh audio signaled over the existing WebSocket with active-speaker rings and per-player local mute (requires HTTPS when hosted).
  - **Watch Live & "Got Next" Waitlist**: extra friends joining a full or active table enter automatically as spectators (hands stay hidden), can queue up with **I Got Next**, and when the game ends the **lowest scorer** (or losing team in 2v2) rotates out to the back of the queue.
- **Tactile Tabletop UI (`public/`)**
  - Emerald felt baize surface, walnut rail border, beveled ivory domino tiles with brass spinner pins, and color-coded or classic ebony pip toggle.
  - 4-way branching board layout (`public/layout.js`) with disjoint spiral arms and automatic zoom-to-fit.
  - Click-to-place **and** drag-and-drop onto glowing ghost slots showing exact open-end sums and `+pts` previews.
  - Synthesized Web Audio sound effects (`public/audio.js`) — tile clacks, boneyard draw slides, turn chime, and scoring chords (no external audio assets required).

## Quick Start

```bash
npm install
npm start
```

Open the printed URL in up to 4 browser tabs or share a room link (`/?room=CODE`) with friends. Set `PORT` to customize the listening port (default `3000`).

## Running Tests

```bash
npm test
```

Runs unit tests covering All Fives spinner scoring, rounding, hidden-hand serialization, 21-tile 4-way layout overlap checks, and a full 4-player WebSocket match lifecycle with reconnect.

## Hosting Online

Because it uses a single Node.js HTTP + WebSocket server with zero database dependencies, you can deploy `/home/antigravity/all-fives-dominoes` directly to any Node hosting platform (Render, Railway, Fly.io, etc.) with build command `npm install` and start command `npm start`.
