import { sound } from './audio.js';
import { createDominoEl } from './domino.js';
import { computeBoardLayout } from './layout.js';
import { VoiceManager } from './voice.js';

const STORAGE_SESSION_KEY = 'fiveup_session_v1';
const STORAGE_NAME_KEY = 'fiveup_player_name_v1';
const STORAGE_PIPS_KEY = 'fiveup_pips_mode_v1';
const STORAGE_HINTS_KEY = 'fiveup_hints_v1';

const appState = {
  ws: null,
  connected: false,
  reconnectTimer: null,
  session: loadSession(), // { code, token, playerId }
  room: null,
  game: null,
  selectedTileId: null,
  draggingTileId: null,
  lastActionTimestamp: 0,
  lastPhase: null,
  lastTurnSeat: null,
  colorPips: true,
  hintsEnabled: true,
  slamArmed: false,
  pendingSlamOrder: null,
  speakingIds: new Set(),
  pendingJoinAfterConnect: null,
  boardResizeObserver: null,
};

function loadSession() {
  try {
    const raw = sessionStorage.getItem(STORAGE_SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveSession(session) {
  appState.session = session;
  try {
    if (session) {
      sessionStorage.setItem(STORAGE_SESSION_KEY, JSON.stringify(session));
    } else {
      sessionStorage.removeItem(STORAGE_SESSION_KEY);
    }
  } catch {
    // ignore
  }
}

function $(id) {
  return document.getElementById(id);
}

// ================= TOAST & MODALS =================
function showToast(message, isError = false) {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast${isError ? ' error' : ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, isError ? 3400 : 2200);
}

function openModal(id) {
  $(id)?.classList.remove('hidden');
}

function closeModal(id) {
  $(id)?.classList.add('hidden');
}

function switchScreen(name) {
  for (const s of ['home', 'lobby', 'game']) {
    const el = $(`screen-${s}`);
    if (el) el.classList.toggle('active', s === name);
  }
}

// ================= WEBSOCKET =================
function wsUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}`;
}

function sendMsg(payload) {
  if (appState.ws && appState.ws.readyState === WebSocket.OPEN) {
    appState.ws.send(JSON.stringify(payload));
    return true;
  }
  showToast('Connecting to game server…', true);
  return false;
}

const voice = new VoiceManager({
  sendSignal: (toPlayerId, data) => {
    if (appState.ws && appState.ws.readyState === WebSocket.OPEN) {
      appState.ws.send(JSON.stringify({ type: 'voice_signal', toPlayerId, data }));
    }
  },
  sendState: (enabled) => {
    if (appState.ws && appState.ws.readyState === WebSocket.OPEN) {
      appState.ws.send(JSON.stringify({ type: 'voice_state', enabled }));
    }
  },
  onSpeakingChange: (playerId, speaking) => {
    if (speaking) appState.speakingIds.add(playerId);
    else appState.speakingIds.delete(playerId);
    applySpeakingClasses();
  },
  onStatusChange: () => {
    updateMicButtons();
    if (appState.room) {
      if (!appState.game) renderLobby();
      else renderGame();
    }
  },
  onError: (msg) => showToast(msg, true),
});

function updateMicButtons() {
  const on = voice.micOn;
  for (const id of ['btn-mic-toggle-lobby', 'btn-mic-toggle-game']) {
    const btn = $(id);
    if (!btn) continue;
    btn.textContent = on ? 'Mic: Live' : 'Mic: Off';
    btn.classList.toggle('mic-live', on);
  }
}

function applySpeakingClasses() {
  document.querySelectorAll('[data-player-id]').forEach((el) => {
    el.classList.toggle('is-speaking', appState.speakingIds.has(el.dataset.playerId));
  });
}

function createMicBadgeEl(playerId, isMe) {
  const muted = !isMe && voice.isPeerMuted(playerId);
  const badge = document.createElement('button');
  badge.type = 'button';
  badge.className = `mic-status-badge${muted ? ' muted-local' : ''}`;
  badge.textContent = muted ? 'Muted' : 'MIC';
  badge.title = isMe
    ? 'Click to turn your microphone off'
    : muted
      ? 'Click to unmute this player for you'
      : 'Click to mute this player for you';
  badge.addEventListener('click', (e) => {
    e.stopPropagation();
    if (isMe) {
      voice.toggleMic();
    } else {
      const nowMuted = voice.togglePeerMute(playerId);
      showToast(nowMuted ? 'Player muted locally' : 'Player unmuted');
      if (appState.room) {
        if (!appState.game) renderLobby();
        else renderOpponents(appState.game);
      }
    }
  });
  return badge;
}

function updateConnUI() {
  const el = $('conn-status-home');
  if (!el) return;
  if (appState.connected) {
    el.textContent = 'Server Ready';
    el.className = 'conn-indicator online';
  } else {
    el.textContent = 'Reconnecting…';
    el.className = 'conn-indicator offline';
  }
}

function connect() {
  if (appState.reconnectTimer) {
    clearTimeout(appState.reconnectTimer);
    appState.reconnectTimer = null;
  }
  try {
    appState.ws = new WebSocket(wsUrl());
  } catch {
    scheduleReconnect();
    return;
  }

  appState.ws.addEventListener('open', () => {
    appState.connected = true;
    updateConnUI();

    // Auto-resume active session if page refreshed or socket dropped
    if (appState.session && appState.session.code && appState.session.token) {
      sendMsg({
        type: 'join_room',
        code: appState.session.code,
        token: appState.session.token,
        name: getPlayerName(),
      });
    } else if (appState.pendingJoinAfterConnect) {
      const p = appState.pendingJoinAfterConnect;
      appState.pendingJoinAfterConnect = null;
      sendMsg(p);
    }
  });

  appState.ws.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    handleServerMessage(msg);
  });

  appState.ws.addEventListener('close', () => {
    appState.connected = false;
    updateConnUI();
    scheduleReconnect();
  });

  appState.ws.addEventListener('error', () => {
    // close handler will schedule reconnect
  });
}

function scheduleReconnect() {
  if (appState.reconnectTimer) return;
  appState.reconnectTimer = setTimeout(() => {
    appState.reconnectTimer = null;
    connect();
  }, 1500);
}

function handleServerMessage(msg) {
  switch (msg.type) {
    case 'joined':
      saveSession({
        code: msg.code,
        token: msg.token,
        playerId: msg.playerId,
      });
      voice.setMyId(msg.playerId);
      // Update URL cleanly without reload for easy copying
      try {
        const url = new URL(location.href);
        url.searchParams.set('room', msg.code);
        history.replaceState({}, '', url.toString());
      } catch {
        // ignore
      }
      if (msg.reconnected) {
        showToast(`Reconnected to room ${msg.code}`);
      }
      break;

    case 'left':
    case 'kicked':
      voice.destroy();
      appState.speakingIds.clear();
      updateMicButtons();
      saveSession(null);
      appState.room = null;
      appState.game = null;
      appState.selectedTileId = null;
      closeModal('modal-round');
      closeModal('modal-match');
      try {
        const url = new URL(location.href);
        url.searchParams.delete('room');
        history.replaceState({}, '', url.toString());
      } catch {
        // ignore
      }
      switchScreen('home');
      if (msg.message) showToast(msg.message, true);
      break;

    case 'error':
      showToast(msg.message || 'Action failed', true);
      // If stored session room no longer exists, clear it
      if (msg.message && msg.message.includes('not found') && appState.session && !appState.room) {
        saveSession(null);
        switchScreen('home');
      }
      break;

    case 'emote':
      displayEmote(msg.seatIndex, msg.text);
      break;

    case 'voice_signal':
      voice.handleSignal(msg.fromPlayerId, msg.data);
      break;

    case 'rotation':
      if (Array.isArray(msg.changes) && msg.changes.length > 0) {
        showToast(msg.changes.join(' · '));
      }
      break;

    case 'voice_state':
      if (appState.room) {
        const targetSeat = (appState.room.seats || []).find((s) => s.id === msg.playerId);
        if (targetSeat) targetSeat.micOn = Boolean(msg.enabled);
        const targetSpec = (appState.room.spectators || []).find((s) => s.id === msg.playerId);
        if (targetSpec) targetSpec.micOn = Boolean(msg.enabled);
      }
      voice.handleRemoteVoiceState(msg.playerId, Boolean(msg.enabled));
      if (!msg.enabled) appState.speakingIds.delete(msg.playerId);
      if (appState.room) {
        if (!appState.game) renderLobby();
        else renderOpponents(appState.game);
      }
      break;

    case 'state':
      appState.room = msg.room;
      appState.game = msg.game;
      if (msg.room?.viewerId) voice.setMyId(msg.room.viewerId);
      if (msg.room?.seats) {
        voice.syncSeats([...msg.room.seats, ...(msg.room.spectators || [])]);
      }
      if (!appState.game) {
        closeModal('modal-round');
        closeModal('modal-match');
        appState.selectedTileId = null;
        appState.lastActionTimestamp = 0;
        appState.lastPhase = null;
        appState.lastTurnSeat = null;
        switchScreen('lobby');
        renderLobby();
      } else {
        switchScreen('game');
        processActionEffects(appState.game);
        renderGame();
      }
      break;
  }
}

// ================= PLAYER PREFERENCES =================
function getPlayerName() {
  const input = $('input-player-name');
  const val = (input?.value || '').trim();
  if (val) {
    try {
      localStorage.setItem(STORAGE_NAME_KEY, val);
    } catch {
      // ignore
    }
    return val;
  }
  try {
    return localStorage.getItem(STORAGE_NAME_KEY) || 'Player';
  } catch {
    return 'Player';
  }
}

function updateSoundButtons() {
  const lobbyBtn = $('btn-sound-toggle-lobby');
  const gameBtn = $('btn-sound-toggle-game');
  if (lobbyBtn) lobbyBtn.textContent = sound.enabled ? 'Sound: On' : 'Sound: Off';
  if (gameBtn) gameBtn.textContent = sound.enabled ? '♪' : '✕';
}

function updatePipsModeUI() {
  document.body.classList.toggle('ebony-pips', !appState.colorPips);
  const btn = $('btn-toggle-pips');
  if (btn) btn.textContent = appState.colorPips ? 'Pips: Color' : 'Pips: Ebony';
}

function updateHintsUI() {
  document.body.classList.toggle('hints-off', !appState.hintsEnabled);
  const label = appState.hintsEnabled ? 'Hints: On' : 'Hints: Off';
  for (const id of ['btn-hints-toggle-lobby', 'btn-toggle-hints']) {
    const btn = $(id);
    if (!btn) continue;
    btn.textContent = label;
    btn.setAttribute('aria-pressed', String(appState.hintsEnabled));
    btn.classList.toggle('hints-off-pill', !appState.hintsEnabled);
  }
}

async function copyInviteLink() {
  const code = appState.room?.code;
  if (!code) return;
  const url = `${location.origin}${location.pathname}?room=${code}`;
  try {
    await navigator.clipboard.writeText(url);
    showToast(`Copied invite link for room ${code}`);
  } catch {
    showToast(`Room code: ${code}`);
  }
}

// ================= AUDIO & BURST EFFECTS =================
function triggerScoreBurst(points, subtitle = '') {
  const layer = $('score-burst-layer');
  if (!layer) return;
  const el = document.createElement('div');
  el.className = 'score-burst';
  el.textContent = typeof points === 'number' ? `+${points}` : String(points);
  if (subtitle) {
    const sub = document.createElement('span');
    sub.className = 'burst-sub';
    sub.textContent = subtitle;
    el.appendChild(sub);
  }
  layer.appendChild(el);
  setTimeout(() => el.remove(), 1600);
}

function triggerTableShake() {
  const vp = $('board-viewport');
  if (!vp) return;
  vp.classList.remove('slam-shake');
  // Force reflow so back-to-back slams re-trigger the shake animation
  void vp.offsetWidth;
  vp.classList.add('slam-shake');
  clearTimeout(vp._slamTimer);
  vp._slamTimer = setTimeout(() => vp.classList.remove('slam-shake'), 520);
}

function processActionEffects(game) {
  const act = game.lastAction;
  const isNewAction = act && act.timestamp && act.timestamp !== appState.lastActionTimestamp;

  if (isNewAction) {
    appState.lastActionTimestamp = act.timestamp;
    if (act.type === 'play') {
      if (act.slam) {
        sound.playSlam(act.tile?.isDouble);
        appState.pendingSlamOrder = game.board?.moveCount ?? null;
        triggerTableShake();
        setTimeout(() => {
          if (appState.pendingSlamOrder === game.board?.moveCount) {
            appState.pendingSlamOrder = null;
          }
        }, 620);
      } else {
        sound.playClack(act.tile?.isDouble);
      }
      if (act.points > 0) {
        sound.playScore(act.points);
        triggerScoreBurst(
          act.points,
          `${act.slam ? 'SLAM! · ' : ''}${act.playerName} · Ends = ${act.sum}`
        );
      } else if (act.slam) {
        triggerScoreBurst('SLAM!', `${act.playerName} shook the table`);
      }
    } else if (act.type === 'draw') {
      sound.playDraw();
    } else if (act.type === 'pass') {
      sound.playPass();
    }
  }

  // Round / Match transition sound
  if (game.phase !== appState.lastPhase) {
    if (game.phase === 'round_end' || game.phase === 'match_end') {
      sound.playRoundWin();
    }
    appState.lastPhase = game.phase;
  }

  // Subtle chime when turn arrives to viewer
  if (
    game.phase === 'playing' &&
    game.currentTurn === game.viewerSeat &&
    appState.lastTurnSeat !== game.currentTurn
  ) {
    sound.playTurn();
  }
  appState.lastTurnSeat = game.currentTurn;
}

// ================= LOBBY RENDERING =================
function renderLobby() {
  const room = appState.room;
  if (!room) return;
  const isHost = room.hostId === room.viewerId;

  $('lobby-room-code').textContent = room.code;
  $('lobby-seat-count').textContent = `${room.seats.length} / ${room.maxPlayers}`;
  $('lobby-host-badge').textContent = isHost ? 'Host Controls' : 'View Only';

  const grid = $('lobby-seats-grid');
  grid.innerHTML = '';

  const showTeamTags = room.rules.teamMode && room.seats.length === 4;
  const seatPositions = ['Seat 1 · South', 'Seat 2 · West', 'Seat 3 · North', 'Seat 4 · East'];

  for (let i = 0; i < room.maxPlayers; i++) {
    const seat = room.seats[i];
    const card = document.createElement('div');

    if (!seat) {
      card.className = 'seat-card empty-slot';
      card.textContent = 'Open Seat';
      grid.appendChild(card);
      continue;
    }

    const isMe = seat.id === room.viewerId;
    card.className = `seat-card occupied${isMe ? ' is-me' : ''}${appState.speakingIds.has(seat.id) ? ' is-speaking' : ''}`;
    card.dataset.playerId = seat.id;

    const top = document.createElement('div');
    top.className = 'seat-card-top';
    const label = document.createElement('span');
    label.className = 'seat-label';
    label.textContent = seatPositions[i] || `Seat ${i + 1}`;
    top.appendChild(label);

    if (showTeamTags) {
      const teamPill = document.createElement('span');
      teamPill.className = `seat-team-pill team-${i % 2}`;
      teamPill.textContent = i % 2 === 0 ? 'Team A' : 'Team B';
      top.appendChild(teamPill);
    } else if (seat.id === room.hostId) {
      const hostPill = document.createElement('span');
      hostPill.className = 'seat-label';
      hostPill.style.color = 'var(--brass-bright)';
      hostPill.textContent = 'HOST';
      top.appendChild(hostPill);
    }

    const name = document.createElement('div');
    name.className = 'seat-name';
    name.textContent = `${seat.name}${isMe ? ' (You)' : ''}`;

    const meta = document.createElement('div');
    meta.className = 'seat-meta-row';
    const roleWrap = document.createElement('span');
    roleWrap.style.display = 'inline-flex';
    roleWrap.style.alignItems = 'center';
    roleWrap.style.gap = '6px';
    const role = document.createElement('span');
    if (seat.isBot) {
      role.textContent = `AI · ${seat.botDifficulty === 'casual' ? 'Casual' : 'Smart'}`;
    } else {
      role.textContent = seat.connected ? 'Online' : 'Reconnecting…';
    }
    roleWrap.appendChild(role);
    if (!seat.isBot && (seat.micOn || (isMe && voice.micOn))) {
      roleWrap.appendChild(createMicBadgeEl(seat.id, isMe));
    }
    meta.appendChild(roleWrap);

    const actions = document.createElement('div');
    actions.style.display = 'flex';
    actions.style.gap = '4px';
    if (!isMe) {
      const swapBtn = document.createElement('button');
      swapBtn.type = 'button';
      swapBtn.className = 'seat-mini-btn';
      swapBtn.textContent = 'Swap';
      swapBtn.title = 'Move to this seat';
      swapBtn.addEventListener('click', () => {
        sendMsg({ type: 'swap_seat', targetSeatIndex: i });
      });
      actions.appendChild(swapBtn);
    }
    if (isHost && seat.id !== room.hostId) {
      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'seat-mini-btn danger';
      rmBtn.textContent = '×';
      rmBtn.title = seat.isBot ? 'Remove bot' : 'Remove player';
      rmBtn.addEventListener('click', () => {
        sendMsg({ type: 'remove_seat', targetId: seat.id });
      });
      actions.appendChild(rmBtn);
    }
    meta.appendChild(actions);

    card.appendChild(top);
    card.appendChild(name);
    card.appendChild(meta);
    grid.appendChild(card);
  }

  // Bot controls visible to host when room has open seats
  const botControls = $('lobby-host-bot-controls');
  const full = room.seats.length >= room.maxPlayers;
  botControls.classList.toggle('hidden', !isHost);
  $('btn-add-smart-bot').disabled = full;
  $('btn-add-casual-bot').disabled = full;

  // Rule controls
  const targetSel = $('rule-target-score');
  const handSel = $('rule-hand-size');
  const fourWayChk = $('rule-four-way');
  const teamChk = $('rule-team-mode');
  const doubleChk = $('rule-highest-double');
  const minTenChk = $('rule-min-first-ten');
  const rotateChk = $('rule-rotate-low');

  targetSel.value = String(room.rules.targetScore);
  handSel.value = String(room.rules.handSize);
  fourWayChk.checked = Boolean(room.rules.fourWaySpinner);
  teamChk.checked = Boolean(room.rules.teamMode);
  doubleChk.checked = Boolean(room.rules.highestDoubleOpens);
  minTenChk.checked = Boolean(room.rules.minFirstScoreTen);
  rotateChk.checked = room.rules.rotateLowScorer !== false;

  for (const el of [targetSel, handSel, fourWayChk, doubleChk, minTenChk, rotateChk]) {
    el.disabled = !isHost;
  }
  teamChk.disabled = !isHost || room.seats.length !== 4;
  $('rule-team-row').style.opacity = room.seats.length === 4 ? '1' : '0.55';

  // Watching / Got Next waitlist in lobby
  const wlWrap = $('lobby-waitlist-wrap');
  const spectators = room.spectators || [];
  if (spectators.length > 0 || room.isSpectator) {
    wlWrap.classList.remove('hidden');
    $('lobby-waitlist-count').textContent = String(spectators.length);
    const chips = $('lobby-waitlist-chips');
    chips.innerHTML = '';
    for (const sp of spectators) {
      const chip = document.createElement('span');
      const isMe = sp.id === room.viewerId;
      chip.className = `wait-chip${sp.waitlistPosition ? ' queued' : ''}${isMe ? ' is-me' : ''}`;
      chip.textContent = sp.waitlistPosition
        ? `#${sp.waitlistPosition} ${sp.name}${isMe ? ' (You)' : ''}`
        : `${sp.name} (watching)`;
      chips.appendChild(chip);
    }
    const wlBtn = $('btn-lobby-waitlist');
    wlBtn.classList.toggle('hidden', !room.isSpectator);
    if (room.isSpectator) {
      wlBtn.textContent = room.inWaitlist
        ? `Leave Queue (#${room.waitlistPosition})`
        : 'I Got Next';
      wlBtn.className = room.inWaitlist ? 'btn btn-ghost btn-sm' : 'btn btn-primary btn-sm';
    }
  } else {
    wlWrap.classList.add('hidden');
  }

  // Start button
  const startBtn = $('btn-start-game');
  const waitNote = $('lobby-wait-note');
  if (isHost) {
    startBtn.classList.remove('hidden');
    startBtn.disabled = room.seats.length < 2;
    waitNote.textContent =
      room.seats.length < 2
        ? 'Invite a friend or add a bot to begin.'
        : 'Ready to deal the ivory tiles.';
  } else {
    startBtn.classList.add('hidden');
    waitNote.textContent = 'Waiting for the host to start the match…';
  }
}

// ================= ACTIVE GAME RENDERING =================
function getSeatSlotMapping(playerCount, viewerSeat) {
  // Maps actual seatIndex -> DOM slot id ('seat-north', 'seat-west', 'seat-east')
  const map = new Map();
  if (viewerSeat < 0) {
    // Spectator view: place seats 1..N-1 around top/left/right; seat 0 renders cleanly inside spectator dock
    return getSeatSlotMapping(playerCount, 0);
  }
  const relative = [];
  for (let i = 1; i < playerCount; i++) {
    relative.push((viewerSeat + i) % playerCount);
  }
  if (playerCount === 2) {
    map.set(relative[0], 'seat-north');
  } else if (playerCount === 3) {
    map.set(relative[0], 'seat-west');
    map.set(relative[1], 'seat-east');
  } else if (playerCount === 4) {
    // Clockwise: viewer is South, next is West, opposite (partner!) is North, last is East
    map.set(relative[0], 'seat-west');
    map.set(relative[1], 'seat-north');
    map.set(relative[2], 'seat-east');
  }
  return map;
}

function renderOpponents(game) {
  const seatEls = {
    'seat-north': $('seat-north'),
    'seat-west': $('seat-west'),
    'seat-east': $('seat-east'),
  };
  for (const el of Object.values(seatEls)) {
    el.innerHTML = '';
    el.classList.add('empty');
    el.removeAttribute('data-seat');
  }

  const mapping = getSeatSlotMapping(game.players.length, game.viewerSeat);
  const target = game.rules.targetScore || 150;

  for (const [seatIdx, slotId] of mapping.entries()) {
    const p = game.players[seatIdx];
    const container = seatEls[slotId];
    if (!p || !container) continue;

    container.classList.remove('empty');
    container.dataset.seat = String(seatIdx);

    const roomSeat = appState.room?.seats?.find((s) => s.id === p.id);
    const card = document.createElement('div');
    card.className = `opp-card${game.phase === 'playing' && game.currentTurn === seatIdx ? ' active-turn' : ''}${!p.connected && !p.isBot ? ' disconnected' : ''}${appState.speakingIds.has(p.id) ? ' is-speaking' : ''}`;
    card.dataset.playerId = p.id;

    const top = document.createElement('div');
    top.className = 'opp-top';

    const nameWrap = document.createElement('div');
    nameWrap.className = 'opp-name-wrap';
    const nameEl = document.createElement('span');
    nameEl.className = 'opp-name';
    nameEl.textContent = p.name;
    nameWrap.appendChild(nameEl);

    if (p.isBot) {
      const botTag = document.createElement('span');
      botTag.className = 'bot-badge';
      botTag.textContent = 'AI';
      nameWrap.appendChild(botTag);
    }
    if (game.teamMode) {
      const tTag = document.createElement('span');
      tTag.className = `team-tag team-${p.team}`;
      tTag.textContent = p.team === 0 ? 'A' : 'B';
      nameWrap.appendChild(tTag);
    }
    if (!p.isBot && roomSeat?.micOn) {
      nameWrap.appendChild(createMicBadgeEl(p.id, false));
    }

    const scoreEl = document.createElement('span');
    scoreEl.className = 'opp-score';
    scoreEl.textContent = String(p.score);
    top.appendChild(nameWrap);
    top.appendChild(scoreEl);

    const prog = document.createElement('div');
    prog.className = 'opp-progress';
    const fill = document.createElement('div');
    fill.className = 'opp-progress-fill';
    fill.style.width = `${Math.min(100, Math.round((p.score / target) * 100))}%`;
    prog.appendChild(fill);

    const row = document.createElement('div');
    row.className = 'opp-tiles-row';
    const backs = document.createElement('div');
    backs.className = 'mini-backs';
    const showCount = Math.min(p.tileCount, 7);
    for (let i = 0; i < showCount; i++) {
      const b = document.createElement('span');
      b.className = 'mini-back';
      backs.appendChild(b);
    }
    const cnt = document.createElement('span');
    cnt.className = 'opp-count-label';
    cnt.textContent = !p.connected && !p.isBot ? 'Offline' : `${p.tileCount} left`;
    row.appendChild(backs);
    row.appendChild(cnt);

    card.appendChild(top);
    card.appendChild(prog);
    card.appendChild(row);
    container.appendChild(card);
  }
}

function renderEndsReadout(game) {
  const readout = $('ends-readout');
  const formula = $('ends-formula');
  const sumEl = $('ends-sum');

  readout.classList.toggle('hidden', !appState.hintsEnabled);
  if (!appState.hintsEnabled) return;

  if (!game.board || !game.board.root) {
    readout.classList.remove('is-multiple');
    formula.textContent = 'Empty';
    sumEl.textContent = '0';
    return;
  }

  const bs = game.boardScore;
  const parts = bs.breakdown.map((b) => (b.isDouble ? `${b.value} (${b.label})` : `${b.value}`));
  formula.textContent = parts.join(' + ');
  sumEl.textContent = bs.points > 0 ? `${bs.sum} ★` : String(bs.sum);
  readout.classList.toggle('is-multiple', bs.points > 0);
}

function renderActionBanner(game) {
  const banner = $('action-banner');
  const act = game.lastAction;
  if (!act) {
    banner.textContent = '';
    return;
  }
  banner.classList.remove('scoring');
  if (act.type === 'round_start') {
    banner.textContent = `Round ${act.round} · ${act.playerName} opens${act.requiredTileId ? ` with [${act.requiredTileId.replace('-', '|')}]` : ''}`;
  } else if (act.type === 'play') {
    const verb = act.slam ? 'SLAMMED' : 'played';
    if (act.points > 0) {
      banner.textContent = `${act.playerName} ${verb} [${act.tile.a}|${act.tile.b}] · Ends ${act.sum} · +${act.points} pts!`;
      banner.classList.add('scoring');
    } else if (act.blockedByMinStart) {
      banner.textContent = `${act.playerName} ${verb} [${act.tile.a}|${act.tile.b}] · Ends ${act.sum} · Need 10+ to get on board`;
    } else {
      banner.textContent = `${act.playerName} ${verb} [${act.tile.a}|${act.tile.b}] · Ends ${act.sum}`;
    }
  } else if (act.type === 'draw') {
    banner.textContent = `${act.playerName} drew a tile (${act.boneyardCount} left)`;
  } else if (act.type === 'pass') {
    banner.textContent = `${act.playerName} passed`;
  }
}

function renderHistory(game) {
  const list = $('history-list');
  list.innerHTML = '';
  const items = [...(game.history || [])].reverse();
  for (const h of items) {
    const li = document.createElement('li');
    li.textContent = h.text;
    if (h.points > 0 || h.type === 'match_end') {
      li.className = 'is-score';
    }
    list.appendChild(li);
  }
}

function renderBoard(game) {
  const viewport = $('board-viewport');
  const stage = $('board-stage');
  const tilesLayer = $('board-tiles-layer');
  const slotsLayer = $('board-slots-layer');
  const emptyPrompt = $('board-empty-prompt');

  tilesLayer.innerHTML = '';
  slotsLayer.innerHTML = '';

  const layout = computeBoardLayout(game.board, game.spinnerFlanked);
  const hasRoot = Boolean(game.board && game.board.root);
  emptyPrompt.classList.toggle('hidden', hasRoot || game.currentTurn === game.viewerSeat);

  // Place tiles (with bone-rattle & shockwave when a SLAM lands!)
  const newestOrder = game.board ? game.board.moveCount : -1;
  const slamActive = appState.pendingSlamOrder !== null && appState.pendingSlamOrder === newestOrder;
  const slamTile = slamActive ? layout.placements.find((p) => p.order === newestOrder) : null;

  for (const p of layout.placements) {
    const isNewest = p.order === newestOrder;
    const wrap = document.createElement('div');
    wrap.className = `board-tile-wrap${slamActive && !isNewest ? ' is-rattling' : ''}`;
    wrap.style.left = `${p.cx}px`;
    wrap.style.top = `${p.cy}px`;

    if (slamActive && !isNewest && slamTile) {
      const dist = Math.hypot(p.cx - slamTile.cx, p.cy - slamTile.cy);
      const strength = Math.max(0.35, 1 - dist / 460);
      const rx = ((Math.random() * 2 - 1) * 5 * strength).toFixed(1);
      const ry = ((6 + Math.random() * 6) * strength).toFixed(1);
      const rr = ((Math.random() * 2 - 1) * 9 * strength).toFixed(1);
      const delay = Math.min(130, Math.round(dist * 0.25));
      wrap.style.setProperty('--rx', `${rx}px`);
      wrap.style.setProperty('--ry', `${ry}px`);
      wrap.style.setProperty('--rr', `${rr}deg`);
      wrap.style.setProperty('--slam-delay', `${delay}ms`);
    }

    const tileEl = createDominoEl({
      p1: p.pips[0],
      p2: p.pips[1],
      vertical: p.vertical,
      size: 'board',
      isSpinner: p.isSpinner,
      isNew: isNewest && !slamActive,
      extraClass: isNewest && slamActive ? 'is-slammed' : '',
    });
    wrap.appendChild(tileEl);
    tilesLayer.appendChild(wrap);
  }

  if (slamTile) {
    const wave = document.createElement('div');
    wave.className = 'slam-shockwave';
    wave.style.left = `${slamTile.cx}px`;
    wave.style.top = `${slamTile.cy}px`;
    tilesLayer.appendChild(wave);
  }

  // Highlight legal placement slots for the currently selected (or dragged) tile
  const activeTileId = appState.draggingTileId || appState.selectedTileId;
  const activeMoves = activeTileId
    ? (game.legalMoves || []).filter((m) => m.tileId === activeTileId)
    : [];

  for (const slot of layout.slots) {
    const matchingMove = activeMoves.find((m) => m.dir === slot.dir);
    if (!matchingMove) continue;

    const showHints = appState.hintsEnabled;
    const slotEl = document.createElement('button');
    slotEl.type = 'button';
    slotEl.className = `drop-slot${showHints && matchingMove.points > 0 ? ' is-scoring' : ''}${appState.slamArmed ? ' is-slam-armed' : ''}`;
    slotEl.style.left = `${slot.cx}px`;
    slotEl.style.top = `${slot.cy}px`;
    slotEl.style.width = `${slot.w}px`;
    slotEl.style.height = `${slot.h}px`;
    slotEl.dataset.dir = slot.dir;
    slotEl.setAttribute(
      'aria-label',
      showHints
        ? `Place on ${slot.dir} end for sum ${matchingMove.resultingSum}${matchingMove.points > 0 ? ` scoring ${matchingMove.points}` : matchingMove.blockedByMinStart ? ' (need 10+ to get on board)' : ''}`
        : `Place on ${slot.dir} end`
    );

    if (showHints) {
      const badge = document.createElement('span');
      badge.className = 'slot-sum-badge';
      badge.textContent =
        matchingMove.points > 0
          ? `+${matchingMove.points}!`
          : `${matchingMove.resultingSum}`;
      slotEl.appendChild(badge);

      if (matchingMove.points > 0 || matchingMove.blockedByMinStart || slot.dir === 'center') {
        const sub = document.createElement('span');
        sub.className = 'slot-sub';
        sub.textContent =
          slot.dir === 'center'
            ? 'Lead'
            : matchingMove.blockedByMinStart
              ? 'Need 10+'
              : `Ends ${matchingMove.resultingSum}`;
        slotEl.appendChild(sub);
      }
    }

    slotEl.addEventListener('click', () => {
      submitPlay(activeTileId, slot.dir);
    });

    slotEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      slotEl.classList.add('drag-over');
    });
    slotEl.addEventListener('dragleave', () => {
      slotEl.classList.remove('drag-over');
    });
    slotEl.addEventListener('drop', (e) => {
      e.preventDefault();
      slotEl.classList.remove('drag-over');
      const droppedId = e.dataTransfer?.getData('text/plain') || appState.draggingTileId;
      if (droppedId) submitPlay(droppedId, slot.dir);
    });

    slotsLayer.appendChild(slotEl);
  }

  // Auto-fit scale & center transform strictly inside the unobstructed board-viewport
  const arena = $('table-arena');
  if (arena) {
    arena.classList.toggle('two-player', game.players.length <= 2);
  }
  const rect = viewport.getBoundingClientRect();
  const availW = Math.max(120, rect.width - 24);
  const availH = Math.max(120, rect.height - 24);

  const bw = layout.bounds.width + 32;
  const bh = layout.bounds.height + 32;
  const scale = Math.max(0.24, Math.min(1.08, Math.min(availW / bw, availH / bh)));
  const centerX = (layout.bounds.minX + layout.bounds.maxX) / 2;
  const centerY = (layout.bounds.minY + layout.bounds.maxY) / 2;

  stage.style.transform = `scale(${scale.toFixed(3)}) translate(${(-centerX).toFixed(1)}px, ${(-centerY).toFixed(1)}px)`;
}

function updateSlamButton() {
  const btn = $('btn-slam-toggle');
  if (!btn) return;
  btn.textContent = appState.slamArmed ? 'SLAM: ARMED!' : 'SLAM!';
  btn.classList.toggle('armed', appState.slamArmed);
}

function submitPlay(tileId, dir) {
  const slam = appState.slamArmed;
  appState.slamArmed = false;
  appState.selectedTileId = null;
  appState.draggingTileId = null;
  updateSlamButton();
  sendMsg({ type: 'play_tile', tileId, dir, slam });
}

function renderPlayerDock(game) {
  const me = game.players[game.viewerSeat];
  if (!me) return;

  const isMyTurn = game.phase === 'playing' && game.currentTurn === game.viewerSeat;
  if (!isMyTurn && appState.slamArmed) {
    appState.slamArmed = false;
  }
  $('self-name').textContent = me.name;
  $('self-avatar').textContent = (me.name || 'P').charAt(0).toUpperCase();
  $('self-score').textContent = String(me.score);
  const selfPlaque = $('self-plaque');
  selfPlaque.dataset.playerId = me.id;
  selfPlaque.classList.toggle('active-turn', isMyTurn);
  selfPlaque.classList.toggle('is-speaking', appState.speakingIds.has(me.id));

  const selfTeam = $('self-team-tag');
  if (game.teamMode) {
    selfTeam.className = `team-tag team-${me.team}`;
    selfTeam.textContent = me.team === 0 ? 'Team A' : 'Team B';
  } else {
    selfTeam.className = 'team-tag hidden';
  }

  const turnPill = $('self-turn-pill');
  if (game.phase !== 'playing') {
    turnPill.textContent = game.phase === 'match_end' ? 'Finished' : 'Round Over';
    turnPill.className = 'turn-pill';
  } else if (isMyTurn) {
    turnPill.textContent = 'Your Turn';
    turnPill.className = 'turn-pill your-turn';
  } else {
    const active = game.players[game.currentTurn];
    turnPill.textContent = active ? `${active.name}` : 'Waiting';
    turnPill.className = 'turn-pill';
  }

  $('boneyard-count').textContent = String(game.boneyardCount);

  // Action buttons
  const canPlayMove = isMyTurn && (game.legalMoves || []).length > 0;
  $('btn-slam-toggle').classList.toggle('hidden', !canPlayMove);
  updateSlamButton();
  $('btn-draw-tile').classList.toggle('hidden', !game.canDraw);
  $('btn-pass-turn').classList.toggle('hidden', !game.canPass);

  // Validate selectedTileId still exists & is legal
  const legalByTile = new Map();
  for (const m of game.legalMoves || []) {
    if (!legalByTile.has(m.tileId)) legalByTile.set(m.tileId, []);
    legalByTile.get(m.tileId).push(m);
  }
  if (appState.selectedTileId && !legalByTile.has(appState.selectedTileId)) {
    appState.selectedTileId = null;
  }

  const showHints = appState.hintsEnabled;

  // Auto-select if it's my opening required move (only with hints on)
  if (
    showHints &&
    isMyTurn &&
    game.requiredTileId &&
    legalByTile.has(game.requiredTileId) &&
    !appState.selectedTileId
  ) {
    appState.selectedTileId = game.requiredTileId;
  }

  // Contextual hint text
  const hintEl = $('rack-hint');
  if (!showHints || game.phase !== 'playing') {
    hintEl.textContent = '';
  } else if (isMyTurn) {
    if (game.canDraw) {
      hintEl.textContent = 'No matching tile — draw from the boneyard';
    } else if (game.canPass) {
      hintEl.textContent = 'No matching tile and boneyard is empty — pass turn';
    } else if (appState.selectedTileId) {
      const moves = legalByTile.get(appState.selectedTileId) || [];
      if (moves.length === 1) {
        const m = moves[0];
        hintEl.textContent = `Click the glowing spot on the board (or click the tile again) to play${m.points > 0 ? ` for +${m.points}!` : ''}`;
      } else {
        hintEl.textContent = `Choose one of ${moves.length} open ends on the board`;
      }
    } else if (game.requiredTileId) {
      hintEl.textContent = `Round 1 opens with [${game.requiredTileId.replace('-', '|')}]`;
    } else {
      hintEl.textContent = 'Select or drag a highlighted tile to play';
    }
  } else {
    hintEl.textContent = '';
  }

  // Render hand tiles
  const handEl = $('player-hand');
  handEl.innerHTML = '';

  const sortedHand = [...(game.myHand || [])].sort((x, y) => {
    if (showHints) {
      const xPlay = legalByTile.has(x.id) ? 1 : 0;
      const yPlay = legalByTile.has(y.id) ? 1 : 0;
      if (xPlay !== yPlay) return yPlay - xPlay;
    }
    return y.pips - x.pips;
  });

  for (const tile of sortedHand) {
    const moves = legalByTile.get(tile.id) || [];
    const playable = isMyTurn && moves.length > 0;
    const selected = appState.selectedTileId === tile.id;
    const bestPts = moves.reduce((mx, m) => Math.max(mx, m.points), 0);

    const btn = document.createElement('button');
    btn.type = 'button';
    if (showHints) {
      btn.className = `hand-tile-btn${playable ? ' playable' : ' dimmed'}${selected ? ' selected' : ''}`;
    } else {
      btn.className = `hand-tile-btn${isMyTurn ? ' playable' : ' dimmed'}${selected ? ' selected' : ''}`;
    }
    btn.dataset.tileId = tile.id;
    btn.draggable = playable;

    const tileEl = createDominoEl({
      p1: tile.a,
      p2: tile.b,
      vertical: true,
      size: 'hand',
    });
    btn.appendChild(tileEl);

    if (showHints && playable && bestPts > 0) {
      const badge = document.createElement('span');
      badge.className = 'hand-tile-badge';
      badge.textContent = `+${bestPts}`;
      btn.appendChild(badge);
    }

    btn.addEventListener('click', () => {
      if (!isMyTurn) return;
      if (!playable) {
        if (!showHints) {
          showToast(
            game.requiredTileId
              ? `Round 1 must open with [${game.requiredTileId.replace('-', '|')}].`
              : "That tile doesn't match any open end.",
            true
          );
        }
        return;
      }
      if (selected && moves.length === 1) {
        submitPlay(tile.id, moves[0].dir);
        return;
      }
      sound.playSelect();
      appState.selectedTileId = selected ? null : tile.id;
      renderPlayerDock(appState.game);
      renderBoard(appState.game);
    });

    btn.addEventListener('dragstart', (e) => {
      if (!playable) {
        e.preventDefault();
        return;
      }
      sound.playSelect();
      appState.draggingTileId = tile.id;
      appState.selectedTileId = tile.id;
      e.dataTransfer?.setData('text/plain', tile.id);
      renderBoard(appState.game);
    });

    btn.addEventListener('dragend', () => {
      appState.draggingTileId = null;
      renderBoard(appState.game);
    });

    handEl.appendChild(btn);
  }
}

function renderSummaryModals(game) {
  const isHost = appState.room && appState.room.hostId === appState.room.viewerId;

  if (game.phase === 'round_end' && game.roundSummary) {
    closeModal('modal-match');
    const s = game.roundSummary;
    $('round-modal-kicker').textContent = `ROUND ${s.round} COMPLETE`;
    if (s.tied) {
      $('round-modal-title').textContent = 'Blocked Game — Tie!';
      $('round-modal-subtitle').textContent = 'Lowest pip count is tied. No bonus points awarded this round.';
    } else {
      $('round-modal-title').textContent = `${s.winnerName} wins the round!`;
      const reasonText = s.reason === 'domino' ? 'Played out (Domino!)' : 'Lowest remaining pips';
      $('round-modal-subtitle').textContent = s.bonusBlockedByMinStart
        ? `${reasonText} · ${s.bonusRaw} pips (${s.rawBonusPoints}) — Need 10+ to get on board (0 pts)`
        : `${reasonText} · ${s.bonusRaw} pips → +${s.bonusPoints} pts`;
    }

    const handsList = $('round-hands-list');
    handsList.innerHTML = '';
    for (const h of s.hands) {
      const row = document.createElement('div');
      const isWin = game.teamMode ? h.team === s.winnerTeam : h.seatIndex === s.winnerSeat;
      row.className = `hand-row${isWin && !s.tied ? ' is-winner' : ''}`;

      const info = document.createElement('div');
      info.className = 'hand-row-info';
      const nm = document.createElement('div');
      nm.className = 'hand-row-name';
      nm.textContent = `${h.name}${game.teamMode ? ` (Team ${h.team === 0 ? 'A' : 'B'})` : ''}`;
      const tilesWrap = document.createElement('div');
      tilesWrap.className = 'hand-row-tiles';
      if (h.hand.length === 0) {
        const empty = document.createElement('span');
        empty.style.fontSize = '0.78rem';
        empty.style.color = 'var(--brass-bright)';
        empty.textContent = 'OUT (Domino!)';
        tilesWrap.appendChild(empty);
      } else {
        for (const t of h.hand) {
          tilesWrap.appendChild(createDominoEl({ p1: t.a, p2: t.b, vertical: false, size: 'mini' }));
        }
      }
      info.appendChild(nm);
      info.appendChild(tilesWrap);

      const pips = document.createElement('div');
      pips.className = 'hand-row-pips';
      pips.textContent = `${h.pips} pips`;
      row.appendChild(info);
      row.appendChild(pips);
      handsList.appendChild(row);
    }

    const scoreBar = $('round-scores-bar');
    scoreBar.innerHTML = '';
    if (game.teamMode) {
      scoreBar.textContent = `Team A: ${s.teamScores[0]}   ·   Team B: ${s.teamScores[1]}`;
    } else {
      scoreBar.textContent = s.scores.map((x) => `${x.name}: ${x.score}`).join('   ·   ');
    }

    $('btn-round-lobby').classList.toggle('hidden', !isHost);
    openModal('modal-round');
  } else {
    closeModal('modal-round');
  }

  if (game.phase === 'match_end' && game.matchWinner) {
    closeModal('modal-round');
    const w = game.matchWinner;
    $('match-modal-title').textContent = `${w.name}`;
    $('match-modal-subtitle').textContent = `Reached ${w.score} points (Goal: ${game.rules.targetScore})`;

    const list = $('match-standings');
    list.innerHTML = '';
    if (game.teamMode) {
      const teams = [0, 1]
        .map((t) => ({
          team: t,
          score: game.teamScores[t],
          names: game.players.filter((p) => p.team === t).map((p) => p.name).join(' & '),
        }))
        .sort((a, b) => b.score - a.score);
      teams.forEach((t, idx) => {
        const row = document.createElement('div');
        row.className = `standing-row${idx === 0 ? ' is-winner' : ''}`;
        row.innerHTML = `<span class="standing-rank">#${idx + 1}</span><span class="standing-name">Team ${t.team === 0 ? 'A' : 'B'} (${escapeHtml(t.names)})</span><span class="standing-score">${t.score}</span>`;
        list.appendChild(row);
      });
    } else {
      const sorted = [...game.players].sort((a, b) => b.score - a.score);
      sorted.forEach((p, idx) => {
        const row = document.createElement('div');
        row.className = `standing-row${idx === 0 ? ' is-winner' : ''}`;
        row.innerHTML = `<span class="standing-rank">#${idx + 1}</span><span class="standing-name">${escapeHtml(p.name)}</span><span class="standing-score">${p.score}</span>`;
        list.appendChild(row);
      });
    }

    $('btn-match-lobby').classList.toggle('hidden', !isHost);
    const rotNote = $('match-rotation-note');
    const preview = appState.room?.rotationPreview;
    if (preview && preview.incoming && preview.incoming.length > 0) {
      const lines = [];
      if (preview.outgoing && preview.outgoing.length > 0) {
        preview.outgoing.forEach((o, idx) => {
          const inc = preview.incoming[idx];
          if (inc) {
            lines.push(`${o.name} (${o.score} pts) rotates out → #${idx + 1} ${inc.name} steps in!`);
          }
        });
      }
      if (preview.incoming.length > (preview.outgoing?.length || 0)) {
        const extra = preview.incoming
          .slice(preview.outgoing?.length || 0)
          .map((x) => x.name)
          .join(', ');
        lines.push(`${extra} joins open seat!`);
      }
      rotNote.textContent = `Next Game: ${lines.join(' · ')}`;
      rotNote.classList.remove('hidden');
      $('btn-rematch').textContent = 'Start Next Game';
    } else {
      rotNote.classList.add('hidden');
      $('btn-rematch').textContent = 'Play Again';
    }
    const isSpec = Boolean(appState.room?.isSpectator);
    $('btn-rematch').classList.toggle('hidden', isSpec && !isHost);
    openModal('modal-match');
  } else {
    closeModal('modal-match');
  }

  // Hide Next Round button from non-host spectators
  if (game.phase === 'round_end') {
    $('btn-next-round').classList.toggle('hidden', Boolean(appState.room?.isSpectator && !isHost));
  }
}

function renderSpectatorDock(room, game) {
  const dock = $('spectator-dock');
  const playerDock = $('player-dock');
  const isSpec = Boolean(room?.isSpectator);

  playerDock.classList.toggle('hidden', isSpec);
  dock.classList.toggle('hidden', !isSpec);
  if (!isSpec) return;

  const p0 = game.players[0];
  const label = $('spectator-count-label');
  if (p0) {
    const turnMark = game.phase === 'playing' && game.currentTurn === 0 ? ' · TURN' : '';
    label.textContent = `Seat 1: ${p0.name} (${p0.score} pts · ${p0.tileCount} left${turnMark})  ·  Hands hidden until round end`;
  } else {
    label.textContent = 'Hands hidden until round end';
  }

  const chips = $('spectator-waitlist-chips');
  chips.innerHTML = '';
  const waitlist = room.waitlist || [];
  if (waitlist.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'spectator-sub';
    empty.textContent = room.rules.rotateLowScorer
      ? 'No one in queue yet — lowest scorer rotates out when you click I Got Next!'
      : 'Queue open for next game';
    chips.appendChild(empty);
  } else {
    for (const w of waitlist) {
      const chip = document.createElement('span');
      const isMe = w.id === room.viewerId;
      chip.className = `wait-chip queued${isMe ? ' is-me' : ''}`;
      chip.textContent = `#${w.position} ${w.name}${isMe ? ' (You)' : ''}`;
      chips.appendChild(chip);
    }
  }

  const btn = $('btn-game-waitlist');
  btn.textContent = room.inWaitlist
    ? `Leave Queue (#${room.waitlistPosition})`
    : 'I Got Next';
  btn.className = room.inWaitlist ? 'btn btn-ghost' : 'btn btn-primary';
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderGame() {
  const game = appState.game;
  const room = appState.room;
  if (!game) return;

  $('game-room-code').textContent = room?.code || '----';
  $('hud-round').textContent = String(game.round);
  $('hud-target').textContent = String(game.rules.targetScore);
  $('hud-min-ten').classList.toggle('hidden', !game.rules.minFirstScoreTen);

  const wlHud = $('hud-waitlist');
  const waitlist = room?.waitlist || [];
  if (waitlist.length > 0) {
    wlHud.classList.remove('hidden');
    $('hud-waitlist-text').textContent =
      waitlist.length === 1 ? waitlist[0].name : `${waitlist[0].name} (+${waitlist.length - 1})`;
  } else {
    wlHud.classList.add('hidden');
  }

  const teamHud = $('hud-team-scoreboard');
  if (game.teamMode) {
    teamHud.classList.remove('hidden');
    $('hud-team-a').textContent = String(game.teamScores[0]);
    $('hud-team-b').textContent = String(game.teamScores[1]);
  } else {
    teamHud.classList.add('hidden');
  }

  renderOpponents(game);
  renderEndsReadout(game);
  renderActionBanner(game);
  renderHistory(game);
  renderSpectatorDock(room, game);
  if (!room?.isSpectator) {
    renderPlayerDock(game);
  }
  renderBoard(game);
  renderSummaryModals(game);
}

function displayEmote(seatIndex, text) {
  if (!appState.game) return;
  let target = null;
  if (seatIndex === appState.game.viewerSeat) {
    target = $('self-plaque');
  } else {
    target = document.querySelector(`.opponent-seat[data-seat="${seatIndex}"] .opp-card`);
  }
  if (!target) return;
  const bubble = document.createElement('div');
  bubble.className = 'emote-bubble';
  bubble.textContent = text;
  target.style.position = 'relative';
  target.appendChild(bubble);
  setTimeout(() => bubble.remove(), 2250);
}

// ================= WIRE UP UI EVENTS =================
function initEvents() {
  // Restore preferences
  try {
    const savedName = localStorage.getItem(STORAGE_NAME_KEY);
    if (savedName) $('input-player-name').value = savedName;
    const savedPips = localStorage.getItem(STORAGE_PIPS_KEY);
    if (savedPips === 'ebony') appState.colorPips = false;
    const savedHints = localStorage.getItem(STORAGE_HINTS_KEY);
    if (savedHints === 'off') appState.hintsEnabled = false;
  } catch {
    // ignore
  }
  updateSoundButtons();
  updatePipsModeUI();
  updateHintsUI();

  // Pre-fill room code from URL query param (?room=XXXX)
  const params = new URLSearchParams(location.search);
  const urlRoom = params.get('room');
  if (urlRoom && !appState.session) {
    $('input-room-code').value = urlRoom.toUpperCase().slice(0, 4);
  }

  // Home actions
  $('btn-create-room').addEventListener('click', () => {
    sound.ensureContext();
    saveSession(null);
    sendMsg({ type: 'create_room', name: getPlayerName() });
  });

  $('btn-quick-solo').addEventListener('click', () => {
    sound.ensureContext();
    saveSession(null);
    sendMsg({
      type: 'create_room',
      name: getPlayerName(),
      addBotsCount: 3,
      botDifficulty: 'smart',
      autoStart: true,
    });
  });

  const handleJoin = () => {
    sound.ensureContext();
    const code = $('input-room-code').value.trim().toUpperCase();
    if (code.length < 4) {
      showToast('Enter a 4-letter room code to join.', true);
      $('input-room-code').focus();
      return;
    }
    saveSession(null);
    sendMsg({ type: 'join_room', code, name: getPlayerName() });
  };
  $('btn-join-room').addEventListener('click', handleJoin);
  $('input-room-code').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleJoin();
  });
  $('input-room-code').addEventListener('input', (e) => {
    e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  });

  // Copy invite links
  $('btn-copy-code-lobby').addEventListener('click', copyInviteLink);
  $('btn-copy-code-game').addEventListener('click', copyInviteLink);

  // Leave buttons
  const handleLeave = () => {
    voice.destroy();
    appState.speakingIds.clear();
    updateMicButtons();
    sendMsg({ type: 'leave_room' });
  };
  $('btn-lobby-leave').addEventListener('click', handleLeave);
  $('btn-game-leave').addEventListener('click', handleLeave);

  // Mic / Voice chat toggles
  const toggleMic = () => {
    voice.toggleMic();
  };
  $('btn-mic-toggle-lobby').addEventListener('click', toggleMic);
  $('btn-mic-toggle-game').addEventListener('click', toggleMic);

  // Sound toggles
  const toggleSound = () => {
    sound.toggle();
    updateSoundButtons();
  };
  $('btn-sound-toggle-lobby').addEventListener('click', toggleSound);
  $('btn-sound-toggle-game').addEventListener('click', toggleSound);

  // Hints toggles (lobby + in-game)
  const toggleHints = () => {
    appState.hintsEnabled = !appState.hintsEnabled;
    try {
      localStorage.setItem(STORAGE_HINTS_KEY, appState.hintsEnabled ? 'on' : 'off');
    } catch {
      // ignore
    }
    updateHintsUI();
    if (appState.game) {
      renderEndsReadout(appState.game);
      renderPlayerDock(appState.game);
      renderBoard(appState.game);
    }
  };
  $('btn-hints-toggle-lobby').addEventListener('click', toggleHints);
  $('btn-toggle-hints').addEventListener('click', toggleHints);

  // Pip color toggle
  $('btn-toggle-pips').addEventListener('click', () => {
    appState.colorPips = !appState.colorPips;
    try {
      localStorage.setItem(STORAGE_PIPS_KEY, appState.colorPips ? 'color' : 'ebony');
    } catch {
      // ignore
    }
    updatePipsModeUI();
  });

  // History drawer
  $('btn-toggle-history').addEventListener('click', () => {
    $('history-drawer').classList.toggle('open');
  });
  $('btn-close-history').addEventListener('click', () => {
    $('history-drawer').classList.remove('open');
  });

  // Rules modals
  for (const id of ['btn-home-rules', 'btn-lobby-rules', 'btn-game-rules']) {
    $(id).addEventListener('click', () => openModal('modal-rules'));
  }
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop && backdrop.id === 'modal-rules') {
        closeModal('modal-rules');
      }
    });
  });

  // Lobby bot & rule controls
  $('btn-add-smart-bot').addEventListener('click', () => {
    sendMsg({ type: 'add_bot', difficulty: 'smart' });
  });
  $('btn-add-casual-bot').addEventListener('click', () => {
    sendMsg({ type: 'add_bot', difficulty: 'casual' });
  });

  const pushRuleUpdate = () => {
    sendMsg({
      type: 'update_rules',
      rules: {
        targetScore: Number($('rule-target-score').value),
        handSize: $('rule-hand-size').value === 'auto' ? 'auto' : Number($('rule-hand-size').value),
        fourWaySpinner: $('rule-four-way').checked,
        teamMode: $('rule-team-mode').checked,
        highestDoubleOpens: $('rule-highest-double').checked,
        minFirstScoreTen: $('rule-min-first-ten').checked,
        rotateLowScorer: $('rule-rotate-low').checked,
      },
    });
  };
  for (const id of [
    'rule-target-score',
    'rule-hand-size',
    'rule-four-way',
    'rule-team-mode',
    'rule-highest-double',
    'rule-min-first-ten',
    'rule-rotate-low',
  ]) {
    $(id).addEventListener('change', pushRuleUpdate);
  }

  const toggleWaitlist = () => {
    if (!appState.room?.isSpectator) return;
    sendMsg({ type: appState.room.inWaitlist ? 'leave_waitlist' : 'join_waitlist' });
  };
  $('btn-lobby-waitlist').addEventListener('click', toggleWaitlist);
  $('btn-game-waitlist').addEventListener('click', toggleWaitlist);

  $('btn-start-game').addEventListener('click', () => {
    sound.ensureContext();
    sendMsg({ type: 'start_game' });
  });

  // In-game action buttons
  $('btn-slam-toggle').addEventListener('click', () => {
    sound.playSelect();
    appState.slamArmed = !appState.slamArmed;
    updateSlamButton();
    if (appState.game) renderBoard(appState.game);
  });
  $('btn-draw-tile').addEventListener('click', () => sendMsg({ type: 'draw_tile' }));
  $('btn-pass-turn').addEventListener('click', () => sendMsg({ type: 'pass_turn' }));
  $('btn-next-round').addEventListener('click', () => sendMsg({ type: 'next_round' }));
  $('btn-rematch').addEventListener('click', () => sendMsg({ type: 'rematch' }));
  $('btn-round-lobby').addEventListener('click', () => sendMsg({ type: 'return_lobby' }));
  $('btn-match-lobby').addEventListener('click', () => sendMsg({ type: 'return_lobby' }));

  // Quick emotes
  document.querySelectorAll('.emote-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      sendMsg({ type: 'emote', text: btn.dataset.emote });
    });
  });

  // Keyboard shortcuts during active play
  window.addEventListener('keydown', (e) => {
    if (!appState.game || appState.game.phase !== 'playing') return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;

    if (e.key === 'Escape') {
      appState.selectedTileId = null;
      appState.slamArmed = false;
      updateSlamButton();
      renderPlayerDock(appState.game);
      renderBoard(appState.game);
    } else if (
      (e.key === 's' || e.key === 'S') &&
      appState.game.currentTurn === appState.game.viewerSeat &&
      (appState.game.legalMoves || []).length > 0
    ) {
      sound.playSelect();
      appState.slamArmed = !appState.slamArmed;
      updateSlamButton();
      renderBoard(appState.game);
    } else if ((e.key === 'd' || e.key === 'D') && appState.game.canDraw) {
      sendMsg({ type: 'draw_tile' });
    } else if ((e.key === 'p' || e.key === 'P') && appState.game.canPass) {
      sendMsg({ type: 'pass_turn' });
    } else if (/^[1-9]$/.test(e.key)) {
      const idx = Number(e.key) - 1;
      const buttons = document.querySelectorAll('#player-hand .hand-tile-btn.playable');
      if (buttons[idx]) buttons[idx].click();
    }
  });

  // Keep board auto-fit crisp on resize
  if (typeof ResizeObserver !== 'undefined') {
    appState.boardResizeObserver = new ResizeObserver(() => {
      if (appState.game) renderBoard(appState.game);
    });
    appState.boardResizeObserver.observe($('board-viewport'));
  } else {
    window.addEventListener('resize', () => {
      if (appState.game) renderBoard(appState.game);
    });
  }
}

initEvents();
connect();
