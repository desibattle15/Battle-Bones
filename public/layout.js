// Precision 4-way branching domino chain layout engine.
// Places tiles pip-to-pip with perpendicular doubles and clean disjoint spiral arms
// so even a full 28-tile game renders without overlap and auto-fits the viewport.

export const SHORT = 42;
export const LONG = 84;
export const GAP = 3;

const VEC = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
};

function turnDirectionForArm(armName, stepState) {
  // Each arm spirals inside its own disjoint region to guarantee zero crossing with spinner arms!
  // stepState: { dir, runCount, turns, legLimit }
  const { runCount, turns } = stepState;

  if (armName === 'right') {
    // Go RIGHT (4 tiles), then bend DOWN (2), then LEFT (3), then DOWN (2), then RIGHT...
    const seq = [
      { dir: 'right', max: 4 },
      { dir: 'down', max: 2 },
      { dir: 'left', max: 3 },
      { dir: 'down', max: 2 },
      { dir: 'right', max: 4 },
    ];
    const current = seq[Math.min(turns, seq.length - 1)];
    if (runCount >= current.max && turns + 1 < seq.length) {
      return { nextDir: seq[turns + 1].dir, turned: true };
    }
    return { nextDir: current.dir, turned: false };
  }

  if (armName === 'left') {
    // Go LEFT (4 tiles), then bend UP (2), then RIGHT (3), then UP (2), then LEFT...
    const seq = [
      { dir: 'left', max: 4 },
      { dir: 'up', max: 2 },
      { dir: 'right', max: 3 },
      { dir: 'up', max: 2 },
      { dir: 'left', max: 4 },
    ];
    const current = seq[Math.min(turns, seq.length - 1)];
    if (runCount >= current.max && turns + 1 < seq.length) {
      return { nextDir: seq[turns + 1].dir, turned: true };
    }
    return { nextDir: current.dir, turned: false };
  }

  if (armName === 'up') {
    // Go UP (2 tiles), then turn RIGHT (4), then UP (2), then LEFT (4)
    const seq = [
      { dir: 'up', max: 2 },
      { dir: 'right', max: 4 },
      { dir: 'up', max: 2 },
      { dir: 'left', max: 4 },
    ];
    const current = seq[Math.min(turns, seq.length - 1)];
    if (runCount >= current.max && turns + 1 < seq.length) {
      return { nextDir: seq[turns + 1].dir, turned: true };
    }
    return { nextDir: current.dir, turned: false };
  }

  // armName === 'down'
  // Go DOWN (2 tiles), then turn LEFT (4), then DOWN (2), then RIGHT (4)
  const seq = [
    { dir: 'down', max: 2 },
    { dir: 'left', max: 4 },
    { dir: 'down', max: 2 },
    { dir: 'right', max: 4 },
  ];
  const current = seq[Math.min(turns, seq.length - 1)];
  if (runCount >= current.max && turns + 1 < seq.length) {
    return { nextDir: seq[turns + 1].dir, turned: true };
  }
  return { nextDir: current.dir, turned: false };
}

function getTileDims(orientation, isDouble) {
  const horiz = orientation === 'left' || orientation === 'right';
  if (horiz) {
    // Horizontal chain: non-double lies flat (LONG x SHORT), double stands vertical (SHORT x LONG)
    return isDouble ? { w: SHORT, h: LONG, vertical: true } : { w: LONG, h: SHORT, vertical: false };
  }
  // Vertical chain: non-double stands vertical (SHORT x LONG), double lies horizontal (LONG x SHORT)
  return isDouble ? { w: LONG, h: SHORT, vertical: false } : { w: SHORT, h: LONG, vertical: true };
}

function getPipOrder(dir, inward, outward, isDouble) {
  // Returns [firstPip, secondPip] where first is left (for horizontal) or top (for vertical)
  if (isDouble) return [inward, outward];
  if (dir === 'right') return [inward, outward];
  if (dir === 'left') return [outward, inward];
  if (dir === 'down') return [inward, outward];
  // up
  return [outward, inward];
}

function boxesOverlap(a, b, pad = 2) {
  return (
    a.cx - a.w / 2 - pad < b.cx + b.w / 2 &&
    a.cx + a.w / 2 + pad > b.cx - b.w / 2 &&
    a.cy - a.h / 2 - pad < b.cy + b.h / 2 &&
    a.cy + a.h / 2 + pad > b.cy - b.h / 2
  );
}

/**
 * Computes screen-space (pre-scale) positions for every placed tile and playable end slot.
 */
export function computeBoardLayout(board, spinnerFlanked = false) {
  const placements = [];
  const slots = [];

  if (!board || !board.root) {
    slots.push({
      dir: 'center',
      cx: 0,
      cy: 0,
      w: LONG,
      h: SHORT,
      vertical: false,
      label: 'Play First Tile',
    });
    return {
      placements,
      slots,
      bounds: { minX: -60, maxX: 60, minY: -50, maxY: 50, width: 120, height: 100 },
    };
  }

  const root = board.root;
  const rootDims = root.isDouble ? { w: SHORT, h: LONG, vertical: true } : { w: LONG, h: SHORT, vertical: false };
  const rootPlacement = {
    id: root.tile.id,
    tile: root.tile,
    cx: 0,
    cy: 0,
    w: rootDims.w,
    h: rootDims.h,
    vertical: rootDims.vertical,
    pips: [root.a, root.b],
    isDouble: root.isDouble,
    isSpinner: Boolean(board.spinner && board.spinner.tileId === root.tile.id),
    order: root.order,
    ownerSeat: root.ownerSeat,
    dir: 'center',
  };
  placements.push(rootPlacement);

  let spinnerBox = rootPlacement.isSpinner ? rootPlacement : null;

  // Helper to lay out one sequential arm
  function layoutArm(armName, startAnchor, initialDir) {
    const entries = board.arms[armName] || [];
    let anchorX = startAnchor.x;
    let anchorY = startAnchor.y;
    let prevDir = initialDir;
    let prevHalfW = startAnchor.halfW;
    let prevHalfH = startAnchor.halfH;
    let prevIsDouble = startAnchor.isDouble;

    const stepState = { dir: initialDir, runCount: 0, turns: 0 };

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      // Prevent turning right ON a double (cleaner visually — turn after a normal tile or allow next turn)
      let dir = prevDir;
      if (i > 0 && !prevIsDouble) {
        const turnInfo = turnDirectionForArm(armName, stepState);
        if (turnInfo.turned) {
          dir = turnInfo.nextDir;
          stepState.turns += 1;
          stepState.runCount = 0;
          stepState.dir = dir;
        }
      }

      const v = VEC[dir];
      const dims = getTileDims(dir, entry.isDouble);
      const isTurn = dir !== prevDir;

      let cx;
      let cy;

      if (isTurn) {
        // Turn cleanly off the outer half of the previous tile so the corner forms an L-joint!
        const pv = VEC[prevDir];
        const prevHoriz = prevDir === 'left' || prevDir === 'right';
        // Align center of the joint end
        const jointOffset = SHORT / 2;
        if (prevHoriz) {
          cx = anchorX + pv.x * (prevHalfW - jointOffset);
          cy = anchorY + v.y * (SHORT / 2 + GAP + dims.h / 2);
        } else {
          cx = anchorX + v.x * (SHORT / 2 + GAP + dims.w / 2);
          cy = anchorY + pv.y * (prevHalfH - jointOffset);
        }
      } else {
        const step = (dir === 'left' || dir === 'right')
          ? prevHalfW + GAP + dims.w / 2
          : prevHalfH + GAP + dims.h / 2;
        cx = anchorX + v.x * step;
        cy = anchorY + v.y * step;
      }

      // Emergency collision nudge if ever cramped
      const candidate = { cx, cy, w: dims.w, h: dims.h };
      if (placements.some((p) => boxesOverlap(candidate, p, 1))) {
        // Try shifting further outward along current vector
        for (let bump = 1; bump <= 4; bump++) {
          candidate.cx = cx + v.x * (bump * (SHORT + GAP));
          candidate.cy = cy + v.y * (bump * (SHORT + GAP));
          if (!placements.some((p) => boxesOverlap(candidate, p, 1))) {
            cx = candidate.cx;
            cy = candidate.cy;
            break;
          }
        }
      }

      const placement = {
        id: entry.tile.id,
        tile: entry.tile,
        cx,
        cy,
        w: dims.w,
        h: dims.h,
        vertical: dims.vertical,
        pips: getPipOrder(dir, entry.inward, entry.outward, entry.isDouble),
        isDouble: entry.isDouble,
        isSpinner: Boolean(board.spinner && board.spinner.tileId === entry.tile.id),
        order: entry.order,
        ownerSeat: entry.ownerSeat,
        dir,
        arm: armName,
      };
      placements.push(placement);
      if (placement.isSpinner) spinnerBox = placement;

      anchorX = cx;
      anchorY = cy;
      prevDir = dir;
      prevHalfW = dims.w / 2;
      prevHalfH = dims.h / 2;
      prevIsDouble = entry.isDouble;
      stepState.runCount += 1;
    }

    // Compute playable ghost slot right past the end of this arm
    let slotDir = prevDir;
    if (entries.length > 0 && !prevIsDouble) {
      const turnInfo = turnDirectionForArm(armName, stepState);
      if (turnInfo.turned) {
        slotDir = turnInfo.nextDir;
      }
    }
    const sv = VEC[slotDir];
    const slotIsTurn = slotDir !== prevDir;
    const slotDims = getTileDims(slotDir, false);

    let sx;
    let sy;
    if (slotIsTurn) {
      const pv = VEC[prevDir];
      const prevHoriz = prevDir === 'left' || prevDir === 'right';
      if (prevHoriz) {
        sx = anchorX + pv.x * (prevHalfW - SHORT / 2);
        sy = anchorY + sv.y * (SHORT / 2 + GAP + slotDims.h / 2);
      } else {
        sx = anchorX + sv.x * (SHORT / 2 + GAP + slotDims.w / 2);
        sy = anchorY + pv.y * (prevHalfH - SHORT / 2);
      }
    } else {
      const step = (slotDir === 'left' || slotDir === 'right')
        ? prevHalfW + GAP + slotDims.w / 2
        : prevHalfH + GAP + slotDims.h / 2;
      sx = anchorX + sv.x * step;
      sy = anchorY + sv.y * step;
    }

    slots.push({
      dir: armName,
      visualDir: slotDir,
      cx: sx,
      cy: sy,
      w: slotDims.w,
      h: slotDims.h,
      vertical: slotDims.vertical,
    });
  }

  // Always lay out LEFT and RIGHT first so spinnerBox is positioned!
  layoutArm(
    'left',
    { x: 0, y: 0, halfW: rootDims.w / 2, halfH: rootDims.h / 2, isDouble: root.isDouble },
    'left'
  );
  layoutArm(
    'right',
    { x: 0, y: 0, halfW: rootDims.w / 2, halfH: rootDims.h / 2, isDouble: root.isDouble },
    'right'
  );

  // Lay out UP and DOWN arms off the spinner once flanked
  if (spinnerBox && (spinnerFlanked || board.arms.up.length > 0 || board.arms.down.length > 0)) {
    layoutArm(
      'up',
      {
        x: spinnerBox.cx,
        y: spinnerBox.cy,
        halfW: spinnerBox.w / 2,
        halfH: spinnerBox.h / 2,
        isDouble: true,
      },
      'up'
    );
    layoutArm(
      'down',
      {
        x: spinnerBox.cx,
        y: spinnerBox.cy,
        halfW: spinnerBox.w / 2,
        halfH: spinnerBox.h / 2,
        isDouble: true,
      },
      'down'
    );
  }

  // Compute bounding box including slots so playable hints never clip off-screen
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const p of [...placements, ...slots]) {
    minX = Math.min(minX, p.cx - p.w / 2);
    maxX = Math.max(maxX, p.cx + p.w / 2);
    minY = Math.min(minY, p.cy - p.h / 2);
    maxY = Math.max(maxY, p.cy + p.h / 2);
  }

  return {
    placements,
    slots,
    bounds: {
      minX,
      maxX,
      minY,
      maxY,
      width: Math.max(120, maxX - minX),
      height: Math.max(100, maxY - minY),
    },
  };
}
