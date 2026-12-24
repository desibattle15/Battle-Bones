import { applyPlacement, getCurrentScoreForSeat, getLegalMoves, getPlayableEnds } from './engine.js';

const BOT_NAMES = [
  'Arthur',
  'Mabel',
  'Clyde',
  'Nadia',
  'Otis',
  'Simone',
  'Rafael',
  'Gwen',
];

export function pickBotName(existingNames = []) {
  const used = new Set(existingNames.map((n) => n.toLowerCase()));
  const available = BOT_NAMES.filter((n) => !used.has(n.toLowerCase()));
  if (available.length > 0) {
    return available[Math.floor(Math.random() * available.length)];
  }
  return `Bot ${existingNames.length + 1}`;
}

/**
 * Selects the best move for a bot player.
 * Returns { action: 'play', tileId, dir } | { action: 'draw' } | { action: 'pass' }.
 */
export function chooseBotAction(state, seatIndex) {
  const player = state.players[seatIndex];
  const currentScore = getCurrentScoreForSeat(state, seatIndex);
  const legalMoves = getLegalMoves(
    state.board,
    player.hand,
    state.rules,
    state.requiredTileId,
    currentScore
  );

  if (legalMoves.length === 0) {
    if (state.boneyard.length > 0) return { action: 'draw' };
    return { action: 'pass' };
  }

  const difficulty = player.botDifficulty || 'smart';

  if (difficulty === 'casual') {
    const scoring = legalMoves.filter((m) => m.points > 0);
    if (scoring.length > 0 && Math.random() < 0.72) {
      scoring.sort((a, b) => b.points - a.points);
      const pick = scoring[0];
      return { action: 'play', tileId: pick.tileId, dir: pick.dir };
    }
    const pick = legalMoves[Math.floor(Math.random() * legalMoves.length)];
    return { action: 'play', tileId: pick.tileId, dir: pick.dir };
  }

  // Smart evaluation
  let bestMove = legalMoves[0];
  let bestScore = -Infinity;

  for (const move of legalMoves) {
    const tile = player.hand.find((t) => t.id === move.tileId);
    const remainingHand = player.hand.filter((t) => t.id !== move.tileId);
    const { board: nextBoard } = applyPlacement(state.board, tile, move.dir, seatIndex, state.rules);
    const nextEnds = getPlayableEnds(nextBoard, state.rules);

    // 1. Direct points scored (primary driver of All Fives)
    let score = move.points * 3.4;

    // 2. Hand flexibility: how many of the open ends can we match next turn?
    const matchValues = new Set(nextEnds.map((e) => e.matchValue));
    let matchingTiles = 0;
    for (const rem of remainingHand) {
      if (matchValues.has(rem.a) || matchValues.has(rem.b)) {
        matchingTiles += 1;
      }
    }
    score += matchingTiles * 2.1;

    // 3. Shedding heavy pips & doubles avoids penalties on domino/blocked rounds
    score += tile.pips * 0.48;
    if (tile.isDouble) {
      // Slightly prefer unloading doubles earlier, especially heavy doubles
      score += 2.2 + tile.a * 0.25;
      // If we have another tile matching the double, extra safe
      const support = remainingHand.filter((r) => r.a === tile.a || r.b === tile.a).length;
      score += support * 0.9;
    }

    // 4. Slight bonus for opening the spinner arms when we have strong hand support
    if (!state.board.spinner && tile.isDouble && move.dir !== 'center') {
      score += 1.4;
    }

    // 5. Avoid leaving an end that is trivially 0 vs 5 unless we score or match it
    if (move.points === 0 && nextEnds.length === 2) {
      const rem = move.resultingSum % 5;
      if (rem === 4 || rem === 1) score -= 0.4;
    }

    // Tiny deterministic tie-break noise so games feel lively
    score += Math.random() * 0.35;

    if (score > bestScore) {
      bestScore = score;
      bestMove = move;
    }
  }

  return { action: 'play', tileId: bestMove.tileId, dir: bestMove.dir };
}
