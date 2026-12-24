// Authoritative All Fives (Muggins / Five Up) Dominoes Game Engine
// Pure JS module — no I/O, fully deterministic given a seed or RNG.

export const DEFAULT_RULES = {
  targetScore: 150,      // 100, 150, 200, 250, 300
  handSize: 'auto',      // 'auto' (7 for 2p, 5 for 3-4p), 5, or 7
  fourWaySpinner: true,  // Classic Five Up: first double opens top/bottom arms once flanked
  teamMode: false,       // 2v2 partnerships (only active with 4 players)
  highestDoubleOpens: true, // Round 1 led by highest double
  minFirstScoreTen: false,  // Optional: must score 10+ to get on the board (first 5 does not count)
  rotateLowScorer: true,    // Got Next: lowest scorer (or losing team in 2v2) rotates out for waiting spectators
  autoDraw: false,       // If false, player clicks Draw until playable or empty
};

export function createDeck() {
  const deck = [];
  for (let a = 0; a <= 6; a++) {
    for (let b = a; b <= 6; b++) {
      deck.push({
        id: `${a}-${b}`,
        a,
        b,
        isDouble: a === b,
        pips: a + b,
      });
    }
  }
  return deck;
}

export function shuffle(arr, rng = Math.random) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function getEffectiveHandSize(playerCount, ruleHandSize = 'auto') {
  if (ruleHandSize === 5 || ruleHandSize === 7) {
    // Safety: 4 players max 7 tiles each (28 total)
    if (playerCount * ruleHandSize > 28) return Math.floor(28 / playerCount);
    return ruleHandSize;
  }
  // Classic All Fives: 7 tiles for 2 players, 5 tiles for 3 or 4 players
  return playerCount === 2 ? 7 : 5;
}

export function createEmptyBoard() {
  return {
    root: null, // { tile, a, b, isDouble, ownerSeat, order }
    // Each arm entry: { tile, inward, outward, isDouble, ownerSeat, order }
    arms: {
      left: [],
      right: [],
      up: [],
      down: [],
    },
    // Spinner tracking:
    // null | { location: 'root' | 'left' | 'right', index: number, value: number, tileId: string }
    spinner: null,
    moveCount: 0,
  };
}

export function isSpinnerFlanked(board) {
  if (!board.spinner) return false;
  if (board.spinner.location === 'root') {
    return board.arms.left.length > 0 && board.arms.right.length > 0;
  }
  if (board.spinner.location === 'left') {
    return board.arms.left.length > board.spinner.index + 1;
  }
  if (board.spinner.location === 'right') {
    return board.arms.right.length > board.spinner.index + 1;
  }
  return false;
}

/**
 * Returns the playable ends on the current board (excluding center when empty).
 * Each entry: { dir: 'left'|'right'|'up'|'down', matchValue: number, scoreValue: number, isDouble: boolean, tileId: string }
 */
export function getPlayableEnds(board, rules = DEFAULT_RULES) {
  if (!board.root) return [];

  const ends = [];

  // LEFT end
  if (board.arms.left.length > 0) {
    const tip = board.arms.left[board.arms.left.length - 1];
    ends.push({
      dir: 'left',
      matchValue: tip.outward,
      scoreValue: tip.isDouble ? tip.outward * 2 : tip.outward,
      isDouble: tip.isDouble,
      tileId: tip.tile.id,
      anchor: 'left',
    });
  } else {
    ends.push({
      dir: 'left',
      matchValue: board.root.a,
      scoreValue: board.root.isDouble ? board.root.a * 2 : board.root.a,
      isDouble: board.root.isDouble,
      tileId: board.root.tile.id,
      anchor: 'root',
    });
  }

  // RIGHT end
  if (board.arms.right.length > 0) {
    const tip = board.arms.right[board.arms.right.length - 1];
    ends.push({
      dir: 'right',
      matchValue: tip.outward,
      scoreValue: tip.isDouble ? tip.outward * 2 : tip.outward,
      isDouble: tip.isDouble,
      tileId: tip.tile.id,
      anchor: 'right',
    });
  } else {
    ends.push({
      dir: 'right',
      matchValue: board.root.b,
      scoreValue: board.root.isDouble ? board.root.b * 2 : board.root.b,
      isDouble: board.root.isDouble,
      tileId: board.root.tile.id,
      anchor: 'root',
    });
  }

  // UP & DOWN spinner ends (only if 4-way spinner enabled and spinner is flanked)
  if (rules.fourWaySpinner && isSpinnerFlanked(board)) {
    for (const dir of ['up', 'down']) {
      if (board.arms[dir].length > 0) {
        const tip = board.arms[dir][board.arms[dir].length - 1];
        ends.push({
          dir,
          matchValue: tip.outward,
          scoreValue: tip.isDouble ? tip.outward * 2 : tip.outward,
          isDouble: tip.isDouble,
          tileId: tip.tile.id,
          anchor: dir,
        });
      } else {
        ends.push({
          dir,
          matchValue: board.spinner.value,
          scoreValue: 0, // Spinner closed once flanked; side arms count 0 until occupied
          isDouble: false,
          tileId: board.spinner.tileId,
          anchor: 'spinner',
        });
      }
    }
  }

  return ends;
}

/**
 * Calculates the open-end sum and points scored (if multiple of 5) for the board.
 */
export function computeBoardScore(board, rules = DEFAULT_RULES) {
  if (!board.root) {
    return { sum: 0, points: 0, breakdown: [] };
  }

  // Single tile on the board
  if (
    board.arms.left.length === 0 &&
    board.arms.right.length === 0 &&
    board.arms.up.length === 0 &&
    board.arms.down.length === 0
  ) {
    if (board.root.isDouble) {
      const val = board.root.a * 2;
      return {
        sum: val,
        points: val > 0 && val % 5 === 0 ? val : 0,
        breakdown: [{ dir: 'center', value: val, label: `${board.root.a}|${board.root.a}`, isDouble: true }],
      };
    }
    const sum = board.root.a + board.root.b;
    return {
      sum,
      points: sum > 0 && sum % 5 === 0 ? sum : 0,
      breakdown: [
        { dir: 'left', value: board.root.a, label: `${board.root.a}`, isDouble: false },
        { dir: 'right', value: board.root.b, label: `${board.root.b}`, isDouble: false },
      ],
    };
  }

  const ends = getPlayableEnds(board, rules);
  const breakdown = [];
  let sum = 0;

  for (const end of ends) {
    if (end.scoreValue > 0 || end.anchor !== 'spinner') {
      breakdown.push({
        dir: end.dir,
        value: end.scoreValue,
        label: end.isDouble ? `${end.matchValue}|${end.matchValue}` : `${end.matchValue}`,
        isDouble: end.isDouble,
      });
      sum += end.scoreValue;
    }
  }

  const points = sum > 0 && sum % 5 === 0 ? sum : 0;
  return { sum, points, breakdown };
}

export function cloneBoard(board) {
  return {
    root: board.root ? { ...board.root, tile: { ...board.root.tile } } : null,
    arms: {
      left: board.arms.left.map((e) => ({ ...e, tile: { ...e.tile } })),
      right: board.arms.right.map((e) => ({ ...e, tile: { ...e.tile } })),
      up: board.arms.up.map((e) => ({ ...e, tile: { ...e.tile } })),
      down: board.arms.down.map((e) => ({ ...e, tile: { ...e.tile } })),
    },
    spinner: board.spinner ? { ...board.spinner } : null,
    moveCount: board.moveCount,
  };
}

/**
 * Applies a tile placement onto a board (mutating a cloned copy) and returns the new board & score result.
 */
export function applyPlacement(board, tile, dir, ownerSeat, rules = DEFAULT_RULES) {
  const next = cloneBoard(board);
  const order = next.moveCount + 1;

  if (!next.root) {
    if (dir !== 'center') {
      throw new Error('First tile must be placed at center');
    }
    next.root = {
      tile: { ...tile },
      a: tile.a,
      b: tile.b,
      isDouble: tile.isDouble,
      ownerSeat,
      order,
    };
    if (tile.isDouble && rules.fourWaySpinner) {
      next.spinner = {
        location: 'root',
        index: -1,
        value: tile.a,
        tileId: tile.id,
      };
    }
    next.moveCount = order;
    return { board: next, score: computeBoardScore(next, rules) };
  }

  const ends = getPlayableEnds(next, rules);
  const end = ends.find((e) => e.dir === dir);
  if (!end) {
    throw new Error(`Direction "${dir}" is not currently playable`);
  }

  if (tile.a !== end.matchValue && tile.b !== end.matchValue) {
    throw new Error(`Tile ${tile.id} does not match open end ${end.matchValue} on ${dir}`);
  }

  const inward = end.matchValue;
  const outward = tile.a === inward ? tile.b : tile.a;

  const entry = {
    tile: { ...tile },
    inward,
    outward,
    isDouble: tile.isDouble,
    ownerSeat,
    order,
  };

  next.arms[dir].push(entry);

  // First double on the board becomes the spinner (only if on main left/right chain)
  if (
    rules.fourWaySpinner &&
    !next.spinner &&
    tile.isDouble &&
    (dir === 'left' || dir === 'right')
  ) {
    next.spinner = {
      location: dir,
      index: next.arms[dir].length - 1,
      value: tile.a,
      tileId: tile.id,
    };
  }

  next.moveCount = order;
  return { board: next, score: computeBoardScore(next, rules) };
}

/**
 * Finds the opening player & required tile for Round 1.
 */
export function findOpeningPlayer(players, highestDoubleOpens = true) {
  if (highestDoubleOpens) {
    // Check doubles 6-6 down to 0-0
    for (let v = 6; v >= 0; v--) {
      const targetId = `${v}-${v}`;
      for (let i = 0; i < players.length; i++) {
        const found = players[i].hand.find((t) => t.id === targetId);
        if (found) {
          return { seatIndex: i, requiredTileId: targetId };
        }
      }
    }
  }
  // Fallback: highest pip sum, tie-break by highest pip
  let bestSeat = 0;
  let bestTile = null;
  for (let i = 0; i < players.length; i++) {
    for (const tile of players[i].hand) {
      if (
        !bestTile ||
        tile.pips > bestTile.pips ||
        (tile.pips === bestTile.pips && Math.max(tile.a, tile.b) > Math.max(bestTile.a, bestTile.b))
      ) {
        bestTile = tile;
        bestSeat = i;
      }
    }
  }
  return { seatIndex: bestSeat, requiredTileId: bestTile ? bestTile.id : null };
}

export function applyMinFirstScoreRule(currentScore, rawPoints, rules = DEFAULT_RULES) {
  if (rawPoints <= 0) {
    return { points: 0, blockedByMinStart: false };
  }
  if (rules.minFirstScoreTen && currentScore === 0 && rawPoints < 10) {
    return { points: 0, blockedByMinStart: true };
  }
  return { points: rawPoints, blockedByMinStart: false };
}

/**
 * Lists all legal moves for a given hand on the current board, including the resulting score preview!
 */
export function getLegalMoves(
  board,
  hand,
  rules = DEFAULT_RULES,
  requiredTileId = null,
  currentScore = null
) {
  const moves = [];
  const candidateTiles = requiredTileId
    ? hand.filter((t) => t.id === requiredTileId)
    : hand;

  const formatScore = (score) => {
    const eff =
      currentScore !== null
        ? applyMinFirstScoreRule(currentScore, score.points, rules)
        : { points: score.points, blockedByMinStart: false };
    return {
      resultingSum: score.sum,
      points: eff.points,
      rawPoints: score.points,
      blockedByMinStart: eff.blockedByMinStart,
      breakdown: score.breakdown,
    };
  };

  if (!board.root) {
    for (const tile of candidateTiles) {
      const { score } = applyPlacement(board, tile, 'center', 0, rules);
      moves.push({
        tileId: tile.id,
        dir: 'center',
        matchValue: null,
        ...formatScore(score),
      });
    }
    return moves;
  }

  const ends = getPlayableEnds(board, rules);
  for (const tile of candidateTiles) {
    for (const end of ends) {
      if (tile.a === end.matchValue || tile.b === end.matchValue) {
        const { score } = applyPlacement(board, tile, end.dir, 0, rules);
        moves.push({
          tileId: tile.id,
          dir: end.dir,
          matchValue: end.matchValue,
          ...formatScore(score),
        });
      }
    }
  }
  return moves;
}

export function handPipTotal(hand) {
  return hand.reduce((sum, t) => sum + t.pips, 0);
}

export function roundToNearestFive(n) {
  if (n <= 0) return 0;
  return Math.round(n / 5) * 5;
}

export function isTeamModeActive(rules, playerCount) {
  return Boolean(rules.teamMode && playerCount === 4);
}

export function getTeamIndex(seatIndex) {
  // Opposite seats share a team: 0 & 2 = Team A (0), 1 & 3 = Team B (1)
  return seatIndex % 2;
}

export function getCurrentScoreForSeat(state, seatIndex) {
  if (isTeamModeActive(state.rules, state.players.length)) {
    return state.teamScores[getTeamIndex(seatIndex)];
  }
  return state.players[seatIndex]?.score ?? 0;
}

/**
 * Creates a fresh match state for a list of seat descriptors.
 * Each seat: { id, name, isBot, botDifficulty, seatIndex }
 */
export function createMatch(playersInput, rulesInput = {}, rng = Math.random) {
  const rules = { ...DEFAULT_RULES, ...rulesInput };
  const players = playersInput.map((p, idx) => ({
    id: p.id,
    name: p.name,
    isBot: Boolean(p.isBot),
    botDifficulty: p.botDifficulty || 'smart',
    seatIndex: idx,
    team: getTeamIndex(idx),
    score: 0,
    roundsWon: 0,
    hand: [],
    connected: p.connected !== false,
  }));

  const state = {
    phase: 'playing', // 'playing' | 'round_end' | 'match_end'
    rules,
    players,
    teamScores: [0, 0],
    round: 0,
    board: createEmptyBoard(),
    boneyard: [],
    currentTurn: 0,
    requiredTileId: null,
    consecutivePasses: 0,
    lastRoundWinner: null,
    lastAction: null,
    roundSummary: null,
    matchWinner: null, // { type: 'player'|'team', id?, team?, name, score }
    history: [],
    rng,
  };

  startRound(state);
  return state;
}

export function startRound(state) {
  const rng = state.rng || Math.random;
  state.round += 1;
  state.board = createEmptyBoard();
  state.phase = 'playing';
  state.consecutivePasses = 0;
  state.roundSummary = null;

  const deck = shuffle(createDeck(), rng);
  const handSize = getEffectiveHandSize(state.players.length, state.rules.handSize);

  for (const player of state.players) {
    player.hand = deck.splice(0, handSize);
  }
  state.boneyard = deck;

  if (state.round === 1 || state.lastRoundWinner === null) {
    const opener = findOpeningPlayer(state.players, state.rules.highestDoubleOpens);
    state.currentTurn = opener.seatIndex;
    state.requiredTileId = state.rules.highestDoubleOpens ? opener.requiredTileId : null;
  } else {
    state.currentTurn = state.lastRoundWinner;
    state.requiredTileId = null;
  }

  const starter = state.players[state.currentTurn];
  state.lastAction = {
    type: 'round_start',
    round: state.round,
    seatIndex: state.currentTurn,
    playerName: starter.name,
    requiredTileId: state.requiredTileId,
    timestamp: Date.now(),
  };
  pushHistory(state, {
    type: 'round_start',
    text: `Round ${state.round} begins — ${starter.name} leads${state.requiredTileId ? ` with [${state.requiredTileId.replace('-', '|')}]` : ''}.`,
  });
}

function pushHistory(state, entry) {
  state.history.push({ ...entry, ts: Date.now() });
  if (state.history.length > 40) {
    state.history.splice(0, state.history.length - 40);
  }
}

function awardPoints(state, seatIndex, points) {
  if (points <= 0) return;
  const player = state.players[seatIndex];
  if (isTeamModeActive(state.rules, state.players.length)) {
    const team = getTeamIndex(seatIndex);
    state.teamScores[team] += points;
    for (const p of state.players) {
      if (getTeamIndex(p.seatIndex) === team) {
        p.score = state.teamScores[team];
      }
    }
  } else {
    player.score += points;
  }
}

function checkMatchWinner(state) {
  const target = state.rules.targetScore;
  if (isTeamModeActive(state.rules, state.players.length)) {
    for (let t = 0; t < 2; t++) {
      if (state.teamScores[t] >= target) {
        const mates = state.players.filter((p) => getTeamIndex(p.seatIndex) === t);
        state.phase = 'match_end';
        state.matchWinner = {
          type: 'team',
          team: t,
          name: `Team ${t === 0 ? 'A' : 'B'} (${mates.map((m) => m.name).join(' & ')})`,
          score: state.teamScores[t],
          memberIds: mates.map((m) => m.id),
        };
        return true;
      }
    }
    return false;
  }

  for (const p of state.players) {
    if (p.score >= target) {
      state.phase = 'match_end';
      state.matchWinner = {
        type: 'player',
        id: p.id,
        seatIndex: p.seatIndex,
        name: p.name,
        score: p.score,
      };
      return true;
    }
  }
  return false;
}

function finalizeRound(state, reason, winnerSeat) {
  const teamMode = isTeamModeActive(state.rules, state.players.length);
  const handsSnapshot = state.players.map((p) => ({
    seatIndex: p.seatIndex,
    id: p.id,
    name: p.name,
    team: getTeamIndex(p.seatIndex),
    hand: p.hand.map((t) => ({ ...t })),
    pips: handPipTotal(p.hand),
  }));

  let bonusRaw = 0;
  let bonusPoints = 0;
  let rawBonusPoints = 0;
  let bonusBlockedByMinStart = false;
  let tied = false;

  if (reason === 'domino') {
    const winnerTeam = getTeamIndex(winnerSeat);
    for (const h of handsSnapshot) {
      if (teamMode) {
        if (h.team !== winnerTeam) bonusRaw += h.pips;
      } else {
        if (h.seatIndex !== winnerSeat) bonusRaw += h.pips;
      }
    }
    rawBonusPoints = roundToNearestFive(bonusRaw);
    const eff = applyMinFirstScoreRule(
      getCurrentScoreForSeat(state, winnerSeat),
      rawBonusPoints,
      state.rules
    );
    bonusPoints = eff.points;
    bonusBlockedByMinStart = eff.blockedByMinStart;
    awardPoints(state, winnerSeat, bonusPoints);
    state.players[winnerSeat].roundsWon += 1;
    state.lastRoundWinner = winnerSeat;
  } else {
    // Blocked game
    if (teamMode) {
      const t0 = handsSnapshot.filter((h) => h.team === 0).reduce((s, h) => s + h.pips, 0);
      const t1 = handsSnapshot.filter((h) => h.team === 1).reduce((s, h) => s + h.pips, 0);
      if (t0 === t1) {
        tied = true;
        winnerSeat = null;
      } else {
        const winTeam = t0 < t1 ? 0 : 1;
        const winPips = Math.min(t0, t1);
        const losePips = Math.max(t0, t1);
        bonusRaw = losePips - winPips;
        rawBonusPoints = roundToNearestFive(bonusRaw);
        const winMember = state.players.find((p) => getTeamIndex(p.seatIndex) === winTeam);
        winnerSeat = winMember.seatIndex;
        const eff = applyMinFirstScoreRule(
          getCurrentScoreForSeat(state, winnerSeat),
          rawBonusPoints,
          state.rules
        );
        bonusPoints = eff.points;
        bonusBlockedByMinStart = eff.blockedByMinStart;
        awardPoints(state, winnerSeat, bonusPoints);
        for (const p of state.players) {
          if (getTeamIndex(p.seatIndex) === winTeam) p.roundsWon += 1;
        }
        state.lastRoundWinner = winnerSeat;
      }
    } else {
      const minPips = Math.min(...handsSnapshot.map((h) => h.pips));
      const leaders = handsSnapshot.filter((h) => h.pips === minPips);
      if (leaders.length > 1) {
        tied = true;
        winnerSeat = null;
      } else {
        winnerSeat = leaders[0].seatIndex;
        const oppTotal = handsSnapshot
          .filter((h) => h.seatIndex !== winnerSeat)
          .reduce((s, h) => s + h.pips, 0);
        bonusRaw = oppTotal - minPips;
        rawBonusPoints = roundToNearestFive(bonusRaw);
        const eff = applyMinFirstScoreRule(
          getCurrentScoreForSeat(state, winnerSeat),
          rawBonusPoints,
          state.rules
        );
        bonusPoints = eff.points;
        bonusBlockedByMinStart = eff.blockedByMinStart;
        awardPoints(state, winnerSeat, bonusPoints);
        state.players[winnerSeat].roundsWon += 1;
        state.lastRoundWinner = winnerSeat;
      }
    }
  }

  const winnerName =
    winnerSeat !== null
      ? teamMode
        ? `Team ${getTeamIndex(winnerSeat) === 0 ? 'A' : 'B'}`
        : state.players[winnerSeat].name
      : null;

  state.roundSummary = {
    round: state.round,
    reason,
    tied,
    winnerSeat,
    winnerTeam: winnerSeat !== null ? getTeamIndex(winnerSeat) : null,
    winnerName,
    bonusRaw,
    bonusPoints,
    rawBonusPoints,
    bonusBlockedByMinStart,
    hands: handsSnapshot,
    scores: state.players.map((p) => ({ seatIndex: p.seatIndex, name: p.name, score: p.score, team: p.team })),
    teamScores: [...state.teamScores],
  };

  if (tied) {
    pushHistory(state, {
      type: 'round_end',
      text: `Round ${state.round} blocked in a tie! No bonus points awarded.`,
    });
  } else if (bonusBlockedByMinStart) {
    pushHistory(state, {
      type: 'round_end',
      text: `Round ${state.round}: ${winnerName} wins (${reason === 'domino' ? 'domino!' : 'lowest pips'}) — ${bonusRaw} pips (${rawBonusPoints}), need 10+ to get on board (0 pts).`,
    });
  } else {
    pushHistory(state, {
      type: 'round_end',
      text: `Round ${state.round}: ${winnerName} wins (${reason === 'domino' ? 'domino!' : 'lowest pips'}) — ${bonusRaw} pips → +${bonusPoints} pts!`,
    });
  }

  if (!checkMatchWinner(state)) {
    state.phase = 'round_end';
  } else {
    pushHistory(state, {
      type: 'match_end',
      text: `🏆 ${state.matchWinner.name} wins the match with ${state.matchWinner.score} points!`,
    });
  }
}

export function playTile(state, seatIndex, tileId, dir, options = {}) {
  if (state.phase !== 'playing') {
    throw new Error('Cannot play tile when round is not active');
  }
  if (seatIndex !== state.currentTurn) {
    throw new Error('Not your turn');
  }
  const player = state.players[seatIndex];
  const tileIdx = player.hand.findIndex((t) => t.id === tileId);
  if (tileIdx === -1) {
    throw new Error('Tile not in hand');
  }
  if (state.requiredTileId && tileId !== state.requiredTileId) {
    throw new Error(`Opening lead must be [${state.requiredTileId.replace('-', '|')}]`);
  }

  const slam = Boolean(options && options.slam);
  const tile = player.hand[tileIdx];
  const { board, score } = applyPlacement(state.board, tile, dir, seatIndex, state.rules);

  player.hand.splice(tileIdx, 1);
  state.board = board;
  state.requiredTileId = null;
  state.consecutivePasses = 0;

  const effScore = applyMinFirstScoreRule(
    getCurrentScoreForSeat(state, seatIndex),
    score.points,
    state.rules
  );

  if (effScore.points > 0) {
    awardPoints(state, seatIndex, effScore.points);
  }

  state.lastAction = {
    type: 'play',
    seatIndex,
    playerName: player.name,
    tileId: tile.id,
    tile: { ...tile },
    dir,
    slam,
    sum: score.sum,
    points: effScore.points,
    rawPoints: score.points,
    blockedByMinStart: effScore.blockedByMinStart,
    breakdown: score.breakdown,
    timestamp: Date.now(),
  };

  const verb = slam ? 'SLAMMED' : 'played';
  pushHistory(state, {
    type: 'play',
    seatIndex,
    points: effScore.points,
    slam,
    text: effScore.points > 0
      ? `${player.name} ${verb} [${tile.a}|${tile.b}] → ends ${score.sum} · +${effScore.points}!`
      : effScore.blockedByMinStart
        ? `${player.name} ${verb} [${tile.a}|${tile.b}] → ends ${score.sum} (need 10+ to get on board)`
        : `${player.name} ${verb} [${tile.a}|${tile.b}] (ends ${score.sum})`,
  });

  // Immediate win on target score during play!
  if (effScore.points > 0 && checkMatchWinner(state)) {
    state.roundSummary = {
      round: state.round,
      reason: 'target_reached',
      tied: false,
      winnerSeat: seatIndex,
      winnerTeam: getTeamIndex(seatIndex),
      winnerName: state.matchWinner.name,
      bonusRaw: 0,
      bonusPoints: 0,
      hands: state.players.map((p) => ({
        seatIndex: p.seatIndex,
        id: p.id,
        name: p.name,
        team: getTeamIndex(p.seatIndex),
        hand: p.hand.map((t) => ({ ...t })),
        pips: handPipTotal(p.hand),
      })),
      scores: state.players.map((p) => ({ seatIndex: p.seatIndex, name: p.name, score: p.score, team: p.team })),
      teamScores: [...state.teamScores],
    };
    pushHistory(state, {
      type: 'match_end',
      text: `🏆 ${state.matchWinner.name} reaches ${state.matchWinner.score} pts and wins the match!`,
    });
    return state.lastAction;
  }

  // Domino out!
  if (player.hand.length === 0) {
    finalizeRound(state, 'domino', seatIndex);
    return state.lastAction;
  }

  // Advance turn
  state.currentTurn = (state.currentTurn + 1) % state.players.length;
  return state.lastAction;
}

export function drawTile(state, seatIndex) {
  if (state.phase !== 'playing') {
    throw new Error('Cannot draw when round is not active');
  }
  if (seatIndex !== state.currentTurn) {
    throw new Error('Not your turn');
  }
  const player = state.players[seatIndex];
  const legal = getLegalMoves(state.board, player.hand, state.rules, state.requiredTileId);
  if (legal.length > 0) {
    throw new Error('You already have a playable tile');
  }
  if (state.boneyard.length === 0) {
    throw new Error('Boneyard is empty');
  }

  const drawn = state.boneyard.pop();
  player.hand.push(drawn);
  const nowLegal = getLegalMoves(state.board, player.hand, state.rules, state.requiredTileId);

  state.lastAction = {
    type: 'draw',
    seatIndex,
    playerName: player.name,
    boneyardCount: state.boneyard.length,
    drawnPlayable: nowLegal.length > 0,
    timestamp: Date.now(),
  };

  pushHistory(state, {
    type: 'draw',
    seatIndex,
    text: `${player.name} drew from the boneyard (${state.boneyard.length} left)`,
  });

  return { drawn, action: state.lastAction };
}

export function passTurn(state, seatIndex) {
  if (state.phase !== 'playing') {
    throw new Error('Cannot pass when round is not active');
  }
  if (seatIndex !== state.currentTurn) {
    throw new Error('Not your turn');
  }
  const player = state.players[seatIndex];
  const legal = getLegalMoves(state.board, player.hand, state.rules, state.requiredTileId);
  if (legal.length > 0) {
    throw new Error('You have a playable tile and cannot pass');
  }
  if (state.boneyard.length > 0) {
    throw new Error('You must draw while tiles remain in the boneyard');
  }

  state.consecutivePasses += 1;
  state.lastAction = {
    type: 'pass',
    seatIndex,
    playerName: player.name,
    timestamp: Date.now(),
  };

  pushHistory(state, {
    type: 'pass',
    seatIndex,
    text: `${player.name} passed`,
  });

  if (state.consecutivePasses >= state.players.length) {
    finalizeRound(state, 'blocked', null);
    return state.lastAction;
  }

  state.currentTurn = (state.currentTurn + 1) % state.players.length;
  return state.lastAction;
}

/**
 * Produces a sanitized view of the match state for a specific player (never leaks opponents' hands!).
 */
export function serializeStateForPlayer(state, viewerId) {
  const viewerIndex = state.players.findIndex((p) => p.id === viewerId);
  const viewer = viewerIndex >= 0 ? state.players[viewerIndex] : null;
  const boardScore = computeBoardScore(state.board, state.rules);
  const playableEnds = getPlayableEnds(state.board, state.rules);

  const revealHands = state.phase === 'round_end' || state.phase === 'match_end';
  const legalMoves =
    viewer && state.phase === 'playing' && state.currentTurn === viewerIndex
      ? getLegalMoves(
          state.board,
          viewer.hand,
          state.rules,
          state.requiredTileId,
          getCurrentScoreForSeat(state, viewerIndex)
        )
      : [];

  return {
    phase: state.phase,
    rules: state.rules,
    teamMode: isTeamModeActive(state.rules, state.players.length),
    teamScores: [...state.teamScores],
    round: state.round,
    board: state.board,
    boardScore,
    playableEnds,
    spinnerFlanked: isSpinnerFlanked(state.board),
    boneyardCount: state.boneyard.length,
    currentTurn: state.currentTurn,
    requiredTileId: state.requiredTileId,
    consecutivePasses: state.consecutivePasses,
    lastAction: state.lastAction,
    roundSummary: state.roundSummary,
    matchWinner: state.matchWinner,
    history: state.history.slice(-18),
    viewerSeat: viewerIndex,
    myHand: viewer ? viewer.hand.map((t) => ({ ...t })) : [],
    legalMoves,
    canDraw:
      viewer &&
      state.phase === 'playing' &&
      state.currentTurn === viewerIndex &&
      legalMoves.length === 0 &&
      state.boneyard.length > 0,
    canPass:
      viewer &&
      state.phase === 'playing' &&
      state.currentTurn === viewerIndex &&
      legalMoves.length === 0 &&
      state.boneyard.length === 0,
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      botDifficulty: p.botDifficulty,
      seatIndex: p.seatIndex,
      team: p.team,
      score: p.score,
      roundsWon: p.roundsWon,
      tileCount: p.hand.length,
      connected: p.connected,
      hand: revealHands ? p.hand.map((t) => ({ ...t })) : undefined,
      pips: revealHands ? handPipTotal(p.hand) : undefined,
    })),
  };
}
