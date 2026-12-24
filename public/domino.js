// Tactile SVG/DOM Domino tile builder shared across board, player hand, and round summary.

// Standard 3x3 pip positions (0-indexed: row 0..2, col 0..2)
const PIP_PATTERNS = {
  0: [],
  1: [[1, 1]],
  2: [[0, 2], [2, 0]],
  3: [[0, 2], [1, 1], [2, 0]],
  4: [[0, 0], [0, 2], [2, 0], [2, 2]],
  5: [[0, 0], [0, 2], [1, 1], [2, 0], [2, 2]],
  6: [[0, 0], [0, 2], [1, 0], [1, 2], [2, 0], [2, 2]],
};

function createHalfEl(value) {
  const half = document.createElement('div');
  half.className = `tile-half pip-val-${value}`;
  const coords = PIP_PATTERNS[value] || [];
  for (const [r, c] of coords) {
    const pip = document.createElement('span');
    pip.className = 'pip';
    pip.style.gridRow = String(r + 1);
    pip.style.gridColumn = String(c + 1);
    half.appendChild(pip);
  }
  return half;
}

/**
 * Creates a domino tile DOM element.
 * @param {object} opts
 * @param {number} opts.p1 - Left (horizontal) or Top (vertical) pip value
 * @param {number} opts.p2 - Right (horizontal) or Bottom (vertical) pip value
 * @param {boolean} [opts.vertical=false]
 * @param {string} [opts.size='board'] - 'board' | 'hand' | 'mini'
 * @param {boolean} [opts.isSpinner=false]
 * @param {boolean} [opts.isNew=false]
 * @param {string} [opts.extraClass='']
 */
export function createDominoEl({
  p1,
  p2,
  vertical = false,
  size = 'board',
  isSpinner = false,
  isNew = false,
  extraClass = '',
}) {
  const el = document.createElement('div');
  el.className = [
    'domino-tile',
    vertical ? 'orient-vertical' : 'orient-horizontal',
    `size-${size}`,
    isSpinner ? 'is-spinner' : '',
    isNew ? 'is-just-played' : '',
    extraClass,
  ]
    .filter(Boolean)
    .join(' ');
  el.setAttribute('aria-label', `Domino ${p1}-${p2}`);

  const h1 = createHalfEl(p1);
  const divider = document.createElement('div');
  divider.className = 'tile-divider';
  const pin = document.createElement('span');
  pin.className = 'brass-pin';
  divider.appendChild(pin);
  const h2 = createHalfEl(p2);

  el.appendChild(h1);
  el.appendChild(divider);
  el.appendChild(h2);

  return el;
}
