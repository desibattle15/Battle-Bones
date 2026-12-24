import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import {
  DEFAULT_RULES,
  applyPlacement,
  createDeck,
  createEmptyBoard,
  createMatch,
  getLegalMoves,
  getPlayableEnds,
  isSpinnerFlanked,
  playTile,
  roundToNearestFive,
  serializeStateForPlayer,
} from '../src/engine.js';
import { chooseBotAction } from '../src/bot.js';
import { createServer } from '../src/server.js';
import { computeBoardLayout } from '../public/layout.js';

function tile(a, b) {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  return { id: `${lo}-${hi}`, a: lo, b: hi, isDouble: lo === hi, pips: lo + hi };
}

test('createDeck produces 28 unique double-six tiles', () => {
  const deck = createDeck();
  assert.equal(deck.length, 28);
  assert.equal(new Set(deck.map((t) => t.id)).size, 28);
});

test('All Fives scoring: root spinner, flanking, 4-way arms, and tip doubles', () => {
  let board = createEmptyBoard();

  // Root [6|6] -> 12 (0 pts)
  let r = applyPlacement(board, tile(6, 6), 'center', 0, DEFAULT_RULES);
  board = r.board;
  assert.equal(r.score.sum, 12);
  assert.equal(r.score.points, 0);
  assert.equal(isSpinnerFlanked(board), false);
  assert.deepEqual(getPlayableEnds(board).map((e) => e.dir), ['left', 'right']);

  // Play [6|4] on right -> left is STILL open double [6|6]=12, right=4 => 16
  r = applyPlacement(board, tile(6, 4), 'right', 1, DEFAULT_RULES);
  board = r.board;
  assert.equal(r.score.sum, 16);
  assert.equal(r.score.points, 0);
  assert.equal(isSpinnerFlanked(board), false);

  // Play [6|3] on left -> spinner now flanked! Left=3, right=4 => 7; up/down now open
  r = applyPlacement(board, tile(6, 3), 'left', 2, DEFAULT_RULES);
  board = r.board;
  assert.equal(r.score.sum, 7);
  assert.equal(isSpinnerFlanked(board), true);
  assert.deepEqual(getPlayableEnds(board).map((e) => e.dir), ['left', 'right', 'up', 'down']);

  // Play [6|5] on up -> 3 + 4 + 5 = 12
  r = applyPlacement(board, tile(6, 5), 'up', 3, DEFAULT_RULES);
  board = r.board;
  assert.equal(r.score.sum, 12);

  // Play [6|2] on down -> 3 + 4 + 5 + 2 = 14
  r = applyPlacement(board, tile(6, 2), 'down', 0, DEFAULT_RULES);
  board = r.board;
  assert.equal(r.score.sum, 14);

  // Play [5|5] double on up tip -> up counts 10! 3 + 4 + 10 + 2 = 19
  r = applyPlacement(board, tile(5, 5), 'up', 1, DEFAULT_RULES);
  board = r.board;
  assert.equal(r.score.sum, 19);

  // Play [5|1] on up tip -> 3 + 4 + 1 + 2 = 10 (+10 pts!)
  r = applyPlacement(board, tile(5, 1), 'up', 2, DEFAULT_RULES);
  board = r.board;
  assert.equal(r.score.sum, 10);
  assert.equal(r.score.points, 10);
});

test('All Fives scoring: non-root spinner opens up/down once flanked', () => {
  let board = createEmptyBoard();

  // Root [4|6] -> 4 + 6 = 10 (+10 pts!)
  let r = applyPlacement(board, tile(4, 6), 'center', 0, DEFAULT_RULES);
  board = r.board;
  assert.equal(r.score.sum, 10);
  assert.equal(r.score.points, 10);
  assert.equal(board.spinner, null);

  // Play [4|4] on left -> becomes spinner! Not flanked yet (only connected toward root)
  r = applyPlacement(board, tile(4, 4), 'left', 1, DEFAULT_RULES);
  board = r.board;
  assert.equal(board.spinner?.tileId, '4-4');
  assert.equal(isSpinnerFlanked(board), false);
  assert.equal(r.score.sum, 14); // left double 8 + right 6

  // Play [4|1] on left -> now flanked! up & down open for 4s
  r = applyPlacement(board, tile(4, 1), 'left', 2, DEFAULT_RULES);
  board = r.board;
  assert.equal(isSpinnerFlanked(board), true);
  assert.equal(r.score.sum, 7); // left 1 + right 6
  assert.deepEqual(getPlayableEnds(board).map((e) => e.dir), ['left', 'right', 'up', 'down']);

  // Play [4|5] on up -> 1 + 6 + 5 = 12
  r = applyPlacement(board, tile(4, 5), 'up', 3, DEFAULT_RULES);
  board = r.board;
  assert.equal(r.score.sum, 12);

  // Play [4|3] on down -> 1 + 6 + 5 + 3 = 15 (+15 pts!)
  r = applyPlacement(board, tile(4, 3), 'down', 0, DEFAULT_RULES);
  board = r.board;
  assert.equal(r.score.sum, 15);
  assert.equal(r.score.points, 15);
});

test('Opening [0|0] double scores 5 when paired with [0|5]', () => {
  let board = createEmptyBoard();
  let r = applyPlacement(board, tile(0, 0), 'center', 0, DEFAULT_RULES);
  board = r.board;
  assert.equal(r.score.sum, 0);
  assert.equal(r.score.points, 0);

  r = applyPlacement(board, tile(0, 5), 'right', 1, DEFAULT_RULES);
  assert.equal(r.score.sum, 5);
  assert.equal(r.score.points, 5);
});

test('roundToNearestFive rounds cleanly', () => {
  assert.equal(roundToNearestFive(0), 0);
  assert.equal(roundToNearestFive(2), 0);
  assert.equal(roundToNearestFive(3), 5);
  assert.equal(roundToNearestFive(7), 5);
  assert.equal(roundToNearestFive(8), 10);
  assert.equal(roundToNearestFive(12), 10);
  assert.equal(roundToNearestFive(13), 15);
});

test('serializeStateForPlayer hides opponent hands during active play', () => {
  const match = createMatch(
    [
      { id: 'p0', name: 'Alice', isBot: false },
      { id: 'p1', name: 'Bob', isBot: false },
      { id: 'p2', name: 'Cara', isBot: false },
      { id: 'p3', name: 'Dan', isBot: false },
    ],
    { targetScore: 150, teamMode: true }
  );

  const view = serializeStateForPlayer(match, 'p0');
  assert.equal(view.teamMode, true);
  assert.equal(view.myHand.length, 5);
  assert.equal(view.players[0].hand, undefined);
  assert.equal(view.players[1].hand, undefined);
  assert.equal(view.players[2].hand, undefined);
  assert.equal(view.players[3].hand, undefined);
  assert.equal(view.players[1].tileCount, 5);
});

test('4-way layout engine has zero tile overlaps under heavy chain growth', () => {
  let board = createEmptyBoard();
  board = applyPlacement(board, tile(6, 6), 'center', 0).board;
  // Build long arms on all 4 sides
  board = applyPlacement(board, tile(6, 5), 'left', 1).board;
  board = applyPlacement(board, tile(5, 5), 'left', 2).board;
  board = applyPlacement(board, tile(5, 4), 'left', 3).board;
  board = applyPlacement(board, tile(4, 3), 'left', 0).board;
  board = applyPlacement(board, tile(3, 2), 'left', 1).board;
  board = applyPlacement(board, tile(2, 1), 'left', 2).board;

  board = applyPlacement(board, tile(6, 4), 'right', 3).board;
  board = applyPlacement(board, tile(4, 4), 'right', 0).board;
  board = applyPlacement(board, tile(4, 2), 'right', 1).board;
  board = applyPlacement(board, tile(2, 2), 'right', 2).board;
  board = applyPlacement(board, tile(2, 0), 'right', 3).board;
  board = applyPlacement(board, tile(0, 1), 'right', 0).board;

  board = applyPlacement(board, tile(6, 3), 'up', 1).board;
  board = applyPlacement(board, tile(3, 3), 'up', 2).board;
  board = applyPlacement(board, tile(3, 1), 'up', 3).board;
  board = applyPlacement(board, tile(1, 5), 'up', 0).board;

  board = applyPlacement(board, tile(6, 2), 'down', 1).board;
  board = applyPlacement(board, tile(2, 3), 'down', 2).board;
  board = applyPlacement(board, tile(3, 4), 'down', 3).board;
  board = applyPlacement(board, tile(4, 0), 'down', 0).board;

  const layout = computeBoardLayout(board, true);
  assert.equal(layout.placements.length, 21);

  for (let i = 0; i < layout.placements.length; i++) {
    for (let j = i + 1; j < layout.placements.length; j++) {
      const a = layout.placements[i];
      const b = layout.placements[j];
      const overlapX = Math.abs(a.cx - b.cx) < (a.w + b.w) / 2 - 0.5;
      const overlapY = Math.abs(a.cy - b.cy) < (a.h + b.h) / 2 - 0.5;
      assert.equal(
        overlapX && overlapY,
        false,
        `Tiles ${a.id} and ${b.id} overlapped! (${a.cx},${a.cy}) vs (${b.cx},${b.cy})`
      );
    }
  }
});

test('Full 4-player WebSocket room lifecycle, hidden hands, gameplay, and reconnect', async () => {
  const { server, rooms } = createServer({ port: 0 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const url = `ws://127.0.0.1:${addr.port}`;

  const connectClient = () =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.messages = [];
      ws.on('message', (data) => {
        ws.messages.push(JSON.parse(String(data)));
      });
      ws.on('open', () => resolve(ws));
      ws.on('error', reject);
    });

  const waitForMsg = (ws, pred, timeoutMs = 4000) =>
    new Promise((resolve, reject) => {
      const existing = ws.messages.find(pred);
      if (existing) {
        ws.messages = ws.messages.filter((m) => m !== existing);
        return resolve(existing);
      }
      const timer = setTimeout(() => {
        ws.off('message', handler);
        reject(new Error('Timed out waiting for WS message'));
      }, timeoutMs);
      const handler = (data) => {
        const msg = JSON.parse(String(data));
        if (pred(msg)) {
          clearTimeout(timer);
          ws.off('message', handler);
          ws.messages = ws.messages.filter((m) => m !== msg);
          resolve(msg);
        }
      };
      ws.on('message', handler);
    });

  const c0 = await connectClient();
  const c1 = await connectClient();
  const c2 = await connectClient();
  const c3 = await connectClient();
  const clients = [c0, c1, c2, c3];

  try {
    c0.send(JSON.stringify({ type: 'create_room', name: 'Host' }));
    const joined0 = await waitForMsg(c0, (m) => m.type === 'joined');
    const code = joined0.code;
    const token0 = joined0.token;

    // Speed up bot timers if any ever fire
    rooms.rooms.get(code).botDelayScale = 0.05;

    for (let i = 1; i < 4; i++) {
      clients[i].send(JSON.stringify({ type: 'join_room', code, name: `P${i}` }));
      await waitForMsg(clients[i], (m) => m.type === 'joined');
    }

    // Enable 2v2 teams & quick target 50 (actually valid target 100)
    c0.send(JSON.stringify({ type: 'update_rules', rules: { targetScore: 100, teamMode: true } }));
    await waitForMsg(c0, (m) => m.type === 'state' && m.room.rules.teamMode === true);

    c0.send(JSON.stringify({ type: 'start_game' }));
    const latestStates = await Promise.all(
      clients.map((ws) => waitForMsg(ws, (m) => m.type === 'state' && m.game))
    );

    // Every player sees 5 own tiles and zero opponent tiles
    for (const st of latestStates) {
      assert.equal(st.game.myHand.length, 5);
      for (const p of st.game.players) {
        assert.equal(p.hand, undefined);
      }
    }

    // Test reconnect for host mid-game
    c0.close();
    await new Promise((r) => setTimeout(r, 80));
    const c0Re = await connectClient();
    clients[0] = c0Re;
    c0Re.send(JSON.stringify({ type: 'join_room', code, token: token0, name: 'Host' }));
    const reJoined = await waitForMsg(c0Re, (m) => m.type === 'joined');
    assert.equal(reJoined.reconnected, true);
    const reState = await waitForMsg(c0Re, (m) => m.type === 'state' && m.game);
    assert.equal(reState.game.myHand.length, 5);

    // Play a full match cooperatively using bot logic until match_end!
    let guard = 0;
    const room = rooms.rooms.get(code);
    while (room.match.phase !== 'match_end' && guard < 400) {
      guard += 1;
      if (room.match.phase === 'round_end') {
        clients[0].messages = [];
        clients[0].send(JSON.stringify({ type: 'next_round' }));
        await waitForMsg(clients[0], (m) => m.type === 'state' && m.game?.phase === 'playing');
        continue;
      }
      const turn = room.match.currentTurn;
      const prevTs = room.match.lastAction?.timestamp ?? 0;
      const decision = chooseBotAction(room.match, turn);
      clients[turn].messages = [];
      if (decision.action === 'play') {
        clients[turn].send(
          JSON.stringify({ type: 'play_tile', tileId: decision.tileId, dir: decision.dir })
        );
      } else if (decision.action === 'draw') {
        clients[turn].send(JSON.stringify({ type: 'draw_tile' }));
      } else {
        clients[turn].send(JSON.stringify({ type: 'pass_turn' }));
      }
      await waitForMsg(
        clients[turn],
        (m) => m.type === 'state' && m.game && (m.game.lastAction?.timestamp ?? 0) >= prevTs
      );
    }

    assert.equal(room.match.phase, 'match_end', 'Match should reach match_end cleanly');
    assert.ok(room.match.matchWinner.score >= 100);
  } finally {
    clients.forEach((ws) => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    });
    await new Promise((resolve) => server.close(resolve));
  }
});

test('minFirstScoreTen blocks opening 5 in play, allows 10+, then unlocks 5s', () => {
  const match = createMatch(
    [
      { id: 'p0', name: 'Alice', isBot: false },
      { id: 'p1', name: 'Bob', isBot: false },
    ],
    { targetScore: 150, highestDoubleOpens: false, minFirstScoreTen: true }
  );

  // Set deterministic board & hands
  match.board = createEmptyBoard();
  match.currentTurn = 0;
  match.requiredTileId = null;
  match.players[0].hand = [tile(2, 3), tile(0, 5), tile(1, 4)];
  match.players[1].hand = [tile(3, 5), tile(2, 2)];

  // Legal move preview for [2|3] (sum=5) at score 0 must show blockedByMinStart: true, points: 0
  const movesAtZero = getLegalMoves(match.board, match.players[0].hand, match.rules, null, 0);
  const fiveMove = movesAtZero.find((m) => m.tileId === '2-3');
  assert.equal(fiveMove.resultingSum, 5);
  assert.equal(fiveMove.rawPoints, 5);
  assert.equal(fiveMove.points, 0);
  assert.equal(fiveMove.blockedByMinStart, true);

  // Playing [2|3] for 5 while at 0 yields 0 pts!
  const a1 = playTile(match, 0, '2-3', 'center');
  assert.equal(a1.sum, 5);
  assert.equal(a1.rawPoints, 5);
  assert.equal(a1.points, 0);
  assert.equal(a1.blockedByMinStart, true);
  assert.equal(match.players[0].score, 0);

  // Bob plays [3|5] on right (3 matches right=3 -> ends are left 2 + right 5 = 7)
  playTile(match, 1, '3-5', 'right');
  assert.equal(match.players[1].score, 0);

  // Set up Alice to score 10: replace left arm tip with clean hand test using [0|5] on right (left 2 + right 0 = 2) -> let's use fresh setup
  match.board = createEmptyBoard();
  match.currentTurn = 0;
  match.players[0].hand = [tile(5, 5), tile(0, 5), tile(1, 2)];
  match.players[1].hand = [tile(5, 0), tile(1, 1)];

  // Playing [5|5] scores 10 -> gets Alice onto the board!
  const a2 = playTile(match, 0, '5-5', 'center');
  assert.equal(a2.points, 10);
  assert.equal(a2.blockedByMinStart, false);
  assert.equal(match.players[0].score, 10);

  // Now Bob plays [0|5] on right -> ends = 10 (left double 5) + 0 = 10 -> Bob gets on board at 10!
  const b1 = playTile(match, 1, '0-5', 'right');
  assert.equal(b1.points, 10);
  assert.equal(match.players[1].score, 10);

  // Now Alice is already on the board (score 10), so a 5-point score MUST count!
  match.board = createEmptyBoard();
  match.currentTurn = 0;
  match.players[0].hand = [tile(2, 3), tile(4, 4)];
  const movesAfterEntry = getLegalMoves(match.board, match.players[0].hand, match.rules, null, 10);
  const openFiveNow = movesAfterEntry.find((m) => m.tileId === '2-3');
  assert.equal(openFiveNow.points, 5);
  assert.equal(openFiveNow.blockedByMinStart, false);

  const a3 = playTile(match, 0, '2-3', 'center');
  assert.equal(a3.points, 5);
  assert.equal(match.players[0].score, 15);
});

test('minFirstScoreTen blocks a 5-point round-end domino bonus at score 0', () => {
  const match = createMatch(
    [
      { id: 'p0', name: 'Alice', isBot: false },
      { id: 'p1', name: 'Bob', isBot: false },
    ],
    { targetScore: 150, highestDoubleOpens: false, minFirstScoreTen: true }
  );

  match.board = createEmptyBoard();
  match.currentTurn = 0;
  match.requiredTileId = null;
  match.players[0].hand = [tile(1, 2)]; // sums to 3 -> 0 pts in play, domino out!
  match.players[1].hand = [tile(2, 3)]; // 5 pips left -> rounds to 5 bonus pts (blocked!)

  playTile(match, 0, '1-2', 'center');
  assert.equal(match.phase, 'round_end');
  assert.equal(match.roundSummary.bonusRaw, 5);
  assert.equal(match.roundSummary.rawBonusPoints, 5);
  assert.equal(match.roundSummary.bonusPoints, 0);
  assert.equal(match.roundSummary.bonusBlockedByMinStart, true);
  assert.equal(match.players[0].score, 0);
});

test('minFirstScoreTen applies to shared team score in 2v2 mode', () => {
  const match = createMatch(
    [
      { id: 'p0', name: 'A1', isBot: false },
      { id: 'p1', name: 'B1', isBot: false },
      { id: 'p2', name: 'A2', isBot: false },
      { id: 'p3', name: 'B2', isBot: false },
    ],
    { targetScore: 150, teamMode: true, highestDoubleOpens: false, minFirstScoreTen: true }
  );

  // Team A (p0, p2) at 0: p0 tries to score 5 -> blocked!
  match.board = createEmptyBoard();
  match.currentTurn = 0;
  match.requiredTileId = null;
  match.players[0].hand = [tile(2, 3), tile(1, 1)];
  match.players[2].hand = [tile(0, 5), tile(2, 2)];
  const p0Play = playTile(match, 0, '2-3', 'center');
  assert.equal(p0Play.points, 0);
  assert.equal(p0Play.blockedByMinStart, true);
  assert.equal(match.teamScores[0], 0);

  // Put Team A on board with 10 -> partner p2 can now score 5!
  match.board = createEmptyBoard();
  match.currentTurn = 0;
  match.players[0].hand = [tile(5, 5), tile(1, 2)];
  playTile(match, 0, '5-5', 'center');
  assert.equal(match.teamScores[0], 10);

  match.board = createEmptyBoard();
  match.currentTurn = 2;
  match.players[2].hand = [tile(1, 4), tile(3, 3)];
  const p2Play = playTile(match, 2, '1-4', 'center');
  assert.equal(p2Play.points, 5);
  assert.equal(p2Play.blockedByMinStart, false);
  assert.equal(match.teamScores[0], 15);
  assert.equal(match.players[0].score, 15);
  assert.equal(match.players[2].score, 15);
});

test('Voice signaling relays strictly within room and clears micOn on disconnect', async () => {
  const { server, rooms } = createServer({ port: 0 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `ws://127.0.0.1:${server.address().port}`;

  const openWs = () =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.messages = [];
      ws.on('message', (data) => ws.messages.push(JSON.parse(String(data))));
      ws.on('open', () => resolve(ws));
      ws.on('error', reject);
    });

  const waitFor = (ws, pred, timeoutMs = 3000) =>
    new Promise((resolve, reject) => {
      const found = ws.messages.find(pred);
      if (found) {
        ws.messages = ws.messages.filter((m) => m !== found);
        return resolve(found);
      }
      const timer = setTimeout(() => {
        ws.off('message', handler);
        reject(new Error('Timed out waiting for WS message'));
      }, timeoutMs);
      const handler = (data) => {
        const msg = JSON.parse(String(data));
        if (pred(msg)) {
          clearTimeout(timer);
          ws.off('message', handler);
          ws.messages = ws.messages.filter((m) => m !== msg);
          resolve(msg);
        }
      };
      ws.on('message', handler);
    });

  const a = await openWs();
  const b = await openWs();
  const outsider = await openWs();

  try {
    a.send(JSON.stringify({ type: 'create_room', name: 'Alice' }));
    const jA = await waitFor(a, (m) => m.type === 'joined');

    b.send(JSON.stringify({ type: 'join_room', code: jA.code, name: 'Bob' }));
    const jB = await waitFor(b, (m) => m.type === 'joined');

    outsider.send(JSON.stringify({ type: 'create_room', name: 'Eve' }));
    const jO = await waitFor(outsider, (m) => m.type === 'joined');

    // Alice enables mic -> Bob receives voice_state, room seat reflects micOn
    a.send(JSON.stringify({ type: 'voice_state', enabled: true }));
    const vs = await waitFor(b, (m) => m.type === 'voice_state');
    assert.equal(vs.playerId, jA.playerId);
    assert.equal(vs.enabled, true);
    assert.equal(rooms.rooms.get(jA.code).seats[0].micOn, true);

    // Alice sends signal to Bob -> Bob receives it
    a.send(
      JSON.stringify({
        type: 'voice_signal',
        toPlayerId: jB.playerId,
        data: { description: { type: 'offer', sdp: 'fake-sdp' } },
      })
    );
    const sig = await waitFor(b, (m) => m.type === 'voice_signal');
    assert.equal(sig.fromPlayerId, jA.playerId);
    assert.equal(sig.data.description.sdp, 'fake-sdp');

    // Alice tries to send signal to outsider in another room -> MUST be dropped
    a.send(
      JSON.stringify({
        type: 'voice_signal',
        toPlayerId: jO.playerId,
        data: { requestOffer: true },
      })
    );
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(outsider.messages.some((m) => m.type === 'voice_signal'), false);

    // Alice disconnects -> Bob receives voice_state enabled: false
    a.close();
    const vsOff = await waitFor(b, (m) => m.type === 'voice_state' && m.enabled === false);
    assert.equal(vsOff.playerId, jA.playerId);
    assert.equal(rooms.rooms.get(jA.code).seats[0].micOn, false);
  } finally {
    [a, b, outsider].forEach((ws) => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    });
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Spectators watch with hidden hands, join Got Next queue, and low scorer rotates out on rematch', async () => {
  const { server, rooms } = createServer({ port: 0 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `ws://127.0.0.1:${server.address().port}`;

  const openWs = () =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.messages = [];
      ws.on('message', (data) => ws.messages.push(JSON.parse(String(data))));
      ws.on('open', () => resolve(ws));
      ws.on('error', reject);
    });

  const waitFor = (ws, pred, timeoutMs = 3000) =>
    new Promise((resolve, reject) => {
      const found = ws.messages.find(pred);
      if (found) {
        ws.messages = ws.messages.filter((m) => m !== found);
        return resolve(found);
      }
      const timer = setTimeout(() => {
        ws.off('message', handler);
        reject(new Error('Timed out waiting for WS message'));
      }, timeoutMs);
      const handler = (data) => {
        const msg = JSON.parse(String(data));
        if (pred(msg)) {
          clearTimeout(timer);
          ws.off('message', handler);
          ws.messages = ws.messages.filter((m) => m !== msg);
          resolve(msg);
        }
      };
      ws.on('message', handler);
    });

  const conns = await Promise.all([openWs(), openWs(), openWs(), openWs(), openWs()]);
  const [p0, p1, p2, p3, spec] = conns;

  try {
    p0.send(JSON.stringify({ type: 'create_room', name: 'P0' }));
    const j0 = await waitFor(p0, (m) => m.type === 'joined');
    const code = j0.code;

    for (const [ws, nm] of [[p1, 'P1'], [p2, 'P2'], [p3, 'P3']]) {
      ws.send(JSON.stringify({ type: 'join_room', code, name: nm }));
      await waitFor(ws, (m) => m.type === 'joined');
    }

    p0.send(JSON.stringify({ type: 'start_game' }));
    await waitFor(p0, (m) => m.type === 'state' && m.game);

    // 5th player joins mid-game -> enters automatically as Spectator!
    spec.send(JSON.stringify({ type: 'join_room', code, name: 'Dana' }));
    const jSpec = await waitFor(spec, (m) => m.type === 'joined');
    assert.equal(jSpec.isSpectator, true);

    const specState = await waitFor(spec, (m) => m.type === 'state' && m.game);
    assert.equal(specState.room.isSpectator, true);
    assert.equal(specState.game.viewerSeat, -1);
    assert.deepEqual(specState.game.myHand, []);
    for (const p of specState.game.players) {
      assert.equal(p.hand, undefined, 'Spectators must not see active hands');
    }

    // Spectator joins "Got Next" waitlist
    spec.messages = [];
    spec.send(JSON.stringify({ type: 'join_waitlist' }));
    const qState = await waitFor(spec, (m) => m.type === 'state' && m.room.inWaitlist);
    assert.equal(qState.room.waitlistPosition, 1);

    // Finish match deterministically with P2 as lowest scorer (20 pts) and P0 winning (150 pts)
    const room = rooms.rooms.get(code);
    room.match.players[0].score = 150;
    room.match.players[1].score = 95;
    room.match.players[2].score = 20;
    room.match.players[3].score = 80;
    room.match.phase = 'match_end';
    room.match.matchWinner = { type: 'player', id: j0.playerId, seatIndex: 0, name: 'P0', score: 150 };
    rooms.broadcastRoomState(room);

    const endState = await waitFor(p0, (m) => m.type === 'state' && m.game?.phase === 'match_end');
    assert.equal(endState.room.rotationPreview.outgoing[0].name, 'P2');
    assert.equal(endState.room.rotationPreview.incoming[0].name, 'Dana');

    // Start next game -> Dana takes P2's seat, P2 moves to back of waitlist as spectator!
    p0.messages = [];
    p0.send(JSON.stringify({ type: 'rematch' }));
    const rotMsg = await waitFor(p0, (m) => m.type === 'rotation');
    assert.ok(rotMsg.changes[0].includes('P2 (20) rotated out → Dana is in!'));

    const nextGame = await waitFor(p0, (m) => m.type === 'state' && m.game?.phase === 'playing');
    assert.equal(nextGame.room.seats[2].name, 'Dana');
    assert.equal(nextGame.room.spectators.length, 1);
    assert.equal(nextGame.room.spectators[0].name, 'P2');
    assert.equal(nextGame.room.waitlist[0].name, 'P2');
  } finally {
    conns.forEach((ws) => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    });
    await new Promise((resolve) => server.close(resolve));
  }
});

test('playTile slam option records slam flag and logs SLAMMED in history', () => {
  const match = createMatch(
    [
      { id: 'p0', name: 'Maya', isBot: false },
      { id: 'p1', name: 'Leo', isBot: false },
    ],
    { targetScore: 150, highestDoubleOpens: false }
  );

  match.board = createEmptyBoard();
  match.currentTurn = 0;
  match.requiredTileId = null;
  match.players[0].hand = [tile(5, 5), tile(1, 2)];

  const action = playTile(match, 0, '5-5', 'center', { slam: true });
  assert.equal(action.slam, true);
  assert.equal(action.points, 10);
  const lastLog = match.history[match.history.length - 1];
  assert.equal(lastLog.slam, true);
  assert.ok(lastLog.text.includes('SLAMMED'));
});



