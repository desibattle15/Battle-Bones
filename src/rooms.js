import crypto from 'node:crypto';
import {
  DEFAULT_RULES,
  createMatch,
  drawTile,
  passTurn,
  playTile,
  serializeStateForPlayer,
  startRound,
} from './engine.js';
import { chooseBotAction, pickBotName } from './bot.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_PLAYERS = 4;

function generateId(bytes = 12) {
  return crypto.randomBytes(bytes).toString('hex');
}

function generateRoomCode(existing) {
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    }
    if (!existing.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 4);
}

function sanitizeName(name) {
  const cleaned = String(name || '').replace(/[\r\n\t<>]/g, '').trim().slice(0, 18);
  return cleaned || 'Player';
}

function sanitizeRules(input = {}, current = DEFAULT_RULES) {
  const validTargets = [100, 150, 200, 250, 300];
  const validHandSizes = ['auto', 5, 7];

  const targetScore = validTargets.includes(Number(input.targetScore))
    ? Number(input.targetScore)
    : current.targetScore;
  const rawHandSize = input.handSize === 'auto' ? 'auto' : Number(input.handSize);
  const handSize = validHandSizes.includes(rawHandSize) ? rawHandSize : current.handSize;

  return {
    targetScore,
    handSize,
    fourWaySpinner:
      typeof input.fourWaySpinner === 'boolean' ? input.fourWaySpinner : current.fourWaySpinner,
    teamMode: typeof input.teamMode === 'boolean' ? input.teamMode : current.teamMode,
    highestDoubleOpens:
      typeof input.highestDoubleOpens === 'boolean'
        ? input.highestDoubleOpens
        : current.highestDoubleOpens,
    minFirstScoreTen:
      typeof input.minFirstScoreTen === 'boolean'
        ? input.minFirstScoreTen
        : current.minFirstScoreTen,
    rotateLowScorer:
      typeof input.rotateLowScorer === 'boolean'
        ? input.rotateLowScorer
        : current.rotateLowScorer,
    autoDraw: false,
  };
}

export class RoomManager {
  constructor() {
    this.rooms = new Map(); // code -> room
    this.connections = new Map(); // ws -> { roomCode, playerId }
    this.botTimers = new Map(); // code -> timeoutId
    this.cleanupInterval = setInterval(() => this.cleanupStaleRooms(), 5 * 60 * 1000);
    if (this.cleanupInterval.unref) this.cleanupInterval.unref();
  }

  cleanupStaleRooms() {
    const now = Date.now();
    for (const [code, room] of this.rooms.entries()) {
      const anyConnected =
        room.seats.some((s) => !s.isBot && s.connected) ||
        room.spectators.some((sp) => sp.connected);
      if (!anyConnected && now - room.lastActivity > 30 * 60 * 1000) {
        this.clearBotTimer(code);
        this.rooms.delete(code);
      }
    }
  }

  clearBotTimer(code) {
    const t = this.botTimers.get(code);
    if (t) {
      clearTimeout(t);
      this.botTimers.delete(code);
    }
  }

  send(ws, payload) {
    if (ws && ws.readyState === 1) {
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        // Ignore closed socket races
      }
    }
  }

  sendError(ws, message) {
    this.send(ws, { type: 'error', message });
  }

  _allHumans(room) {
    return [
      ...room.seats.filter((s) => !s.isBot),
      ...room.spectators,
    ];
  }

  broadcast(room, builderFn) {
    for (const member of this._allHumans(room)) {
      if (member.ws && member.ws.readyState === 1) {
        const msg = builderFn(member);
        if (msg) this.send(member.ws, msg);
      }
    }
  }

  broadcastRoomState(room) {
    room.lastActivity = Date.now();
    this.broadcast(room, (member) => ({
      type: 'state',
      room: this.serializeLobby(room, member.id),
      game: room.match ? serializeStateForPlayer(room.match, member.id) : null,
    }));
  }

  _cleanWaitlist(room) {
    room.waitlist = room.waitlist.filter((id) =>
      room.spectators.some((sp) => sp.id === id && sp.connected)
    );
  }

  _computeOutgoingSeats(room, match, countNeeded) {
    if (!match || countNeeded <= 0) return [];
    const teamMode = Boolean(match.rules.teamMode && match.players.length === 4);
    const outgoing = [];

    // 1. Replace AI bots first so humans never get bumped before a bot
    for (let i = 0; i < room.seats.length && outgoing.length < countNeeded; i++) {
      if (room.seats[i].isBot) outgoing.push(i);
    }
    if (outgoing.length >= countNeeded) return outgoing;

    // 2. If room has open slots (< 4), caller handles appending before calling this.
    if (!room.rules.rotateLowScorer) return outgoing;

    // 3. Rotate out lowest scorer (individual) or losing team (2v2)
    if (teamMode) {
      const losingTeam = match.teamScores[0] <= match.teamScores[1] ? 0 : 1;
      const winTeam = match.matchWinner?.team;
      const targetTeam = typeof winTeam === 'number' ? 1 - winTeam : losingTeam;
      const candidates = room.seats
        .map((s, idx) => ({ seat: s, idx, team: idx % 2 }))
        .filter((c) => !c.seat.isBot && !outgoing.includes(c.idx) && c.team === targetTeam);
      for (const c of candidates) {
        if (outgoing.length >= countNeeded || outgoing.length >= 2) break;
        outgoing.push(c.idx);
      }
      return outgoing;
    }

    // Individual mode: rotate out 1 lowest scorer (never bump match winner)
    const winnerId = match.matchWinner?.id;
    const candidates = room.seats
      .map((s, idx) => {
        const mp = match.players[idx];
        const snap = match.roundSummary?.hands?.find((h) => h.id === s.id);
        return {
          seat: s,
          idx,
          score: mp ? mp.score : 0,
          pips: snap ? snap.pips : 0,
        };
      })
      .filter((c) => !c.seat.isBot && !outgoing.includes(c.idx) && c.seat.id !== winnerId)
      .sort((a, b) => a.score - b.score || b.pips - a.pips || b.idx - a.idx);

    if (candidates.length > 0) {
      outgoing.push(candidates[0].idx);
    }
    return outgoing;
  }

  _buildRotationPreview(room) {
    if (!room.match || room.match.phase !== 'match_end') return null;
    this._cleanWaitlist(room);
    if (room.waitlist.length === 0) return null;

    const queue = room.waitlist
      .map((id) => room.spectators.find((sp) => sp.id === id))
      .filter(Boolean);
    const openSlots = Math.max(0, MAX_PLAYERS - room.seats.length);
    const remainingAfterOpen = Math.max(0, queue.length - openSlots);
    const outgoingIdxs = this._computeOutgoingSeats(room, room.match, remainingAfterOpen);
    const totalIncoming = Math.min(queue.length, openSlots + outgoingIdxs.length);
    if (totalIncoming === 0) return null;

    return {
      incoming: queue.slice(0, totalIncoming).map((sp) => ({ id: sp.id, name: sp.name })),
      outgoing: outgoingIdxs.map((idx) => ({
        seatIndex: idx,
        id: room.seats[idx].id,
        name: room.seats[idx].name,
        score: room.match.players[idx]?.score ?? 0,
        isBot: room.seats[idx].isBot,
      })),
    };
  }

  _rotateQueueIntoSeats(room, prevMatch) {
    this._cleanWaitlist(room);
    if (room.waitlist.length === 0) return [];
    const changes = [];
    const displacedToBack = [];

    // 1. Replace AI bots first
    for (let i = 0; i < room.seats.length && room.waitlist.length > 0; i++) {
      if (!room.seats[i].isBot) continue;
      const nextId = room.waitlist.shift();
      const spIdx = room.spectators.findIndex((sp) => sp.id === nextId);
      if (spIdx === -1) continue;
      const [incoming] = room.spectators.splice(spIdx, 1);
      const oldBot = room.seats[i];
      room.seats[i] = { ...incoming, isBot: false, botDifficulty: null };
      changes.push(`${incoming.name} replaced ${oldBot.name}`);
    }

    // 2. Fill open seats if fewer than 4
    while (room.seats.length < MAX_PLAYERS && room.waitlist.length > 0) {
      const nextId = room.waitlist.shift();
      const spIdx = room.spectators.findIndex((sp) => sp.id === nextId);
      if (spIdx === -1) continue;
      const [incoming] = room.spectators.splice(spIdx, 1);
      room.seats.push({ ...incoming, isBot: false, botDifficulty: null });
      changes.push(`${incoming.name} joined the table`);
    }

    // 3. Rotate out low scorer / losing team if spectators are still waiting
    if (room.waitlist.length > 0 && room.rules.rotateLowScorer && prevMatch) {
      const outgoingIdxs = this._computeOutgoingSeats(room, prevMatch, room.waitlist.length);
      for (const seatIdx of outgoingIdxs) {
        if (room.waitlist.length === 0) break;
        const nextId = room.waitlist.shift();
        const spIdx = room.spectators.findIndex((sp) => sp.id === nextId);
        if (spIdx === -1) continue;
        const [incoming] = room.spectators.splice(spIdx, 1);
        const outgoing = room.seats[seatIdx];
        const outScore = prevMatch.players[seatIdx]?.score ?? 0;

        room.seats[seatIdx] = { ...incoming, isBot: false, botDifficulty: null };
        const asSpectator = {
          id: outgoing.id,
          token: outgoing.token,
          name: outgoing.name,
          connected: outgoing.connected,
          ws: outgoing.ws,
          micOn: Boolean(outgoing.micOn),
        };
        room.spectators.push(asSpectator);
        if (asSpectator.connected) displacedToBack.push(asSpectator.id);
        changes.push(`${outgoing.name} (${outScore}) rotated out → ${incoming.name} is in!`);
      }
    }

    // Append rotated-out players to the back of the Got Next queue
    for (const id of displacedToBack) {
      if (!room.waitlist.includes(id)) room.waitlist.push(id);
    }

    return changes;
  }

  serializeLobby(room, viewerId) {
    this._cleanWaitlist(room);
    const isSpectator = room.spectators.some((sp) => sp.id === viewerId);
    const waitlistPos = room.waitlist.indexOf(viewerId);
    return {
      code: room.code,
      hostId: room.hostId,
      status: room.match ? 'in_game' : 'lobby',
      rules: { ...room.rules },
      maxPlayers: MAX_PLAYERS,
      viewerId,
      isSpectator,
      inWaitlist: waitlistPos !== -1,
      waitlistPosition: waitlistPos !== -1 ? waitlistPos + 1 : null,
      seats: room.seats.map((s, idx) => ({
        seatIndex: idx,
        id: s.id,
        name: s.name,
        isBot: s.isBot,
        botDifficulty: s.botDifficulty,
        connected: s.isBot ? true : s.connected,
        micOn: Boolean(!s.isBot && s.micOn),
        team: idx % 2,
      })),
      spectators: room.spectators.map((sp) => ({
        id: sp.id,
        name: sp.name,
        connected: sp.connected,
        micOn: Boolean(sp.micOn),
        waitlistPosition:
          room.waitlist.indexOf(sp.id) !== -1 ? room.waitlist.indexOf(sp.id) + 1 : null,
      })),
      waitlist: room.waitlist
        .map((id, idx) => {
          const sp = room.spectators.find((x) => x.id === id);
          return sp ? { id: sp.id, name: sp.name, position: idx + 1 } : null;
        })
        .filter(Boolean),
      rotationPreview: this._buildRotationPreview(room),
    };
  }

  createRoom(ws, { name, rules, addBotsCount = 0, botDifficulty = 'smart', autoStart = false } = {}) {
    this.detachSocket(ws);
    const code = generateRoomCode(this.rooms);
    const playerId = generateId(8);
    const token = generateId(16);

    const hostSeat = {
      id: playerId,
      token,
      name: sanitizeName(name),
      isBot: false,
      botDifficulty: null,
      connected: true,
      micOn: false,
      ws,
    };

    const room = {
      code,
      hostId: playerId,
      rules: sanitizeRules(rules, DEFAULT_RULES),
      seats: [hostSeat],
      spectators: [],
      waitlist: [],
      match: null,
      createdAt: Date.now(),
      lastActivity: Date.now(),
      botDelayScale: 1,
    };

    const botsToAdd = Math.max(0, Math.min(3, Number(addBotsCount) || 0));
    for (let i = 0; i < botsToAdd; i++) {
      this._appendBot(room, botDifficulty === 'casual' ? 'casual' : 'smart');
    }

    this.rooms.set(code, room);
    this.connections.set(ws, { roomCode: code, playerId });

    this.send(ws, {
      type: 'joined',
      code,
      playerId,
      token,
      isHost: true,
    });

    if (autoStart && room.seats.length >= 2) {
      const effectiveRules = { ...room.rules };
      if (room.seats.length !== 4) effectiveRules.teamMode = false;
      room.match = createMatch(
        room.seats.map((s, idx) => ({
          id: s.id,
          name: s.name,
          isBot: s.isBot,
          botDifficulty: s.botDifficulty,
          connected: s.connected,
          seatIndex: idx,
        })),
        effectiveRules
      );
      this.broadcastRoomState(room);
      this.scheduleBotTurnIfNeeded(room);
      return room;
    }

    this.broadcastRoomState(room);
    return room;
  }

  _appendBot(room, difficulty = 'smart') {
    if (room.seats.length >= MAX_PLAYERS) return null;
    const bot = {
      id: `bot-${generateId(6)}`,
      token: null,
      name: pickBotName(room.seats.map((s) => s.name)),
      isBot: true,
      botDifficulty: difficulty === 'casual' ? 'casual' : 'smart',
      connected: true,
      ws: null,
    };
    room.seats.push(bot);
    return bot;
  }

  joinRoom(ws, { code, name, token } = {}) {
    const cleanCode = String(code || '').trim().toUpperCase();
    const room = this.rooms.get(cleanCode);
    if (!room) {
      return this.sendError(ws, `Room "${cleanCode}" not found. Check the 4-letter code and try again.`);
    }

    // Reconnect existing human player or spectator via token
    if (token) {
      const existing = room.seats.find((s) => !s.isBot && s.token === token);
      if (existing) {
        this.detachSocket(ws);
        if (existing.ws && existing.ws !== ws) {
          try {
            existing.ws.close(1000, 'Reconnected elsewhere');
          } catch {
            // ignore
          }
        }
        existing.ws = ws;
        existing.connected = true;
        if (name) existing.name = sanitizeName(name);
        if (room.match) {
          const mp = room.match.players.find((p) => p.id === existing.id);
          if (mp) {
            mp.connected = true;
            mp.name = existing.name;
          }
        }
        this.connections.set(ws, { roomCode: cleanCode, playerId: existing.id });
        this.send(ws, {
          type: 'joined',
          code: cleanCode,
          playerId: existing.id,
          token: existing.token,
          isHost: room.hostId === existing.id,
          isSpectator: false,
          reconnected: true,
        });
        this.broadcastRoomState(room);
        return room;
      }

      const existingSpec = room.spectators.find((sp) => sp.token === token);
      if (existingSpec) {
        this.detachSocket(ws);
        if (existingSpec.ws && existingSpec.ws !== ws) {
          try {
            existingSpec.ws.close(1000, 'Reconnected elsewhere');
          } catch {
            // ignore
          }
        }
        existingSpec.ws = ws;
        existingSpec.connected = true;
        if (name) existingSpec.name = sanitizeName(name);
        this.connections.set(ws, { roomCode: cleanCode, playerId: existingSpec.id });
        this.send(ws, {
          type: 'joined',
          code: cleanCode,
          playerId: existingSpec.id,
          token: existingSpec.token,
          isHost: room.hostId === existingSpec.id,
          isSpectator: true,
          reconnected: true,
        });
        this.broadcastRoomState(room);
        return room;
      }
    }

    // If match already started or lobby is 4/4 humans, join seamlessly as a Spectator!
    let joinAsSpectator = Boolean(room.match);
    if (!joinAsSpectator && room.seats.length >= MAX_PLAYERS) {
      const botIdx = room.seats.findIndex((s) => s.isBot);
      if (botIdx !== -1) {
        // Real friend replaces a bot in lobby!
        room.seats.splice(botIdx, 1);
      } else {
        joinAsSpectator = true;
      }
    }

    this.detachSocket(ws);
    const playerId = generateId(8);
    const newToken = generateId(16);

    if (joinAsSpectator) {
      room.spectators.push({
        id: playerId,
        token: newToken,
        name: sanitizeName(name),
        connected: true,
        micOn: false,
        ws,
      });
      this.connections.set(ws, { roomCode: cleanCode, playerId });
      this.send(ws, {
        type: 'joined',
        code: cleanCode,
        playerId,
        token: newToken,
        isHost: false,
        isSpectator: true,
      });
      this.broadcastRoomState(room);
      return room;
    }

    room.seats.push({
      id: playerId,
      token: newToken,
      name: sanitizeName(name),
      isBot: false,
      botDifficulty: null,
      connected: true,
      micOn: false,
      ws,
    });

    this.connections.set(ws, { roomCode: cleanCode, playerId });
    this.send(ws, {
      type: 'joined',
      code: cleanCode,
      playerId,
      token: newToken,
      isHost: room.hostId === playerId,
      isSpectator: false,
    });
    this.broadcastRoomState(room);
    return room;
  }

  detachSocket(ws) {
    const info = this.connections.get(ws);
    if (!info) return;
    this.connections.delete(ws);

    const room = this.rooms.get(info.roomCode);
    if (!room) return;

    const spec = room.spectators.find((sp) => sp.id === info.playerId);
    if (spec && spec.ws === ws) {
      spec.ws = null;
      spec.connected = false;
      if (spec.micOn) {
        spec.micOn = false;
        this.broadcast(room, () => ({
          type: 'voice_state',
          seatIndex: -1,
          playerId: spec.id,
          enabled: false,
        }));
      }
      this._cleanWaitlist(room);
      this.broadcastRoomState(room);
      return;
    }

    const seat = room.seats.find((s) => s.id === info.playerId);
    if (!seat || seat.ws !== ws) return;

    seat.ws = null;
    seat.connected = false;
    if (seat.micOn) {
      seat.micOn = false;
      this.broadcast(room, () => ({
        type: 'voice_state',
        seatIndex: room.seats.indexOf(seat),
        playerId: seat.id,
        enabled: false,
      }));
    }
    if (room.match) {
      const mp = room.match.players.find((p) => p.id === seat.id);
      if (mp) mp.connected = false;
    }

    // Transfer host if needed in lobby
    if (room.hostId === seat.id) {
      const nextHuman = room.seats.find((s) => !s.isBot && s.connected);
      if (nextHuman) {
        room.hostId = nextHuman.id;
      }
    }

    this.broadcastRoomState(room);
  }

  leaveRoom(ws) {
    const info = this.connections.get(ws);
    if (!info) return;
    this.connections.delete(ws);

    const room = this.rooms.get(info.roomCode);
    if (!room) return;

    // Handle spectator leaving
    const spIdx = room.spectators.findIndex((sp) => sp.id === info.playerId);
    if (spIdx !== -1) {
      const leavingSpec = room.spectators[spIdx];
      if (leavingSpec.micOn) {
        leavingSpec.micOn = false;
        this.broadcast(room, (s) =>
          s.id === leavingSpec.id
            ? null
            : {
                type: 'voice_state',
                seatIndex: -1,
                playerId: leavingSpec.id,
                enabled: false,
              }
        );
      }
      room.spectators.splice(spIdx, 1);
      room.waitlist = room.waitlist.filter((id) => id !== leavingSpec.id);
      if (!room.seats.some((s) => !s.isBot) && room.spectators.length === 0) {
        this.clearBotTimer(room.code);
        this.rooms.delete(room.code);
        return;
      }
      this.broadcastRoomState(room);
      return;
    }

    const idx = room.seats.findIndex((s) => s.id === info.playerId);
    if (idx === -1) return;

    const leavingSeat = room.seats[idx];
    if (leavingSeat.micOn) {
      leavingSeat.micOn = false;
      this.broadcast(room, (s) =>
        s.id === leavingSeat.id
          ? null
          : {
              type: 'voice_state',
              seatIndex: idx,
              playerId: leavingSeat.id,
              enabled: false,
            }
      );
    }

    if (!room.match) {
      room.seats.splice(idx, 1);
      if (room.hostId === info.playerId) {
        const nextHuman = room.seats.find((s) => !s.isBot);
        room.hostId = nextHuman ? nextHuman.id : null;
      }
      if (!room.seats.some((s) => !s.isBot) && room.spectators.length === 0) {
        this.clearBotTimer(room.code);
        this.rooms.delete(room.code);
        return;
      }
      this.broadcastRoomState(room);
    } else {
      // During active match, turn leaving player into a smart bot so the match continues seamlessly!
      const leaving = room.seats[idx];
      leaving.isBot = true;
      leaving.micOn = false;
      leaving.botDifficulty = 'smart';
      leaving.ws = null;
      leaving.connected = true;
      if (!leaving.name.endsWith(' (Bot)')) {
        leaving.name = `${leaving.name} (Bot)`.slice(0, 18);
      }
      const mp = room.match.players.find((p) => p.id === leaving.id);
      if (mp) {
        mp.isBot = true;
        mp.botDifficulty = 'smart';
        mp.connected = true;
        mp.name = leaving.name;
      }
      if (room.hostId === leaving.id) {
        const nextHuman = room.seats.find((s) => !s.isBot);
        room.hostId = nextHuman ? nextHuman.id : null;
      }
      if (!room.seats.some((s) => !s.isBot) && room.spectators.length === 0) {
        this.clearBotTimer(room.code);
        this.rooms.delete(room.code);
        return;
      }
      this.broadcastRoomState(room);
      this.scheduleBotTurnIfNeeded(room);
    }
  }

  getPlayerContext(ws) {
    const info = this.connections.get(ws);
    if (!info) return null;
    const room = this.rooms.get(info.roomCode);
    if (!room) return null;
    const seatIndex = room.seats.findIndex((s) => s.id === info.playerId);
    if (seatIndex === -1) return null;
    return { room, seat: room.seats[seatIndex], seatIndex };
  }

  getMemberContext(ws) {
    const info = this.connections.get(ws);
    if (!info) return null;
    const room = this.rooms.get(info.roomCode);
    if (!room) return null;
    const seatIndex = room.seats.findIndex((s) => s.id === info.playerId);
    if (seatIndex !== -1) {
      return { room, member: room.seats[seatIndex], seatIndex, isSpectator: false };
    }
    const spec = room.spectators.find((sp) => sp.id === info.playerId);
    if (spec) {
      return { room, member: spec, seatIndex: -1, isSpectator: true };
    }
    return null;
  }

  handleMessage(ws, raw) {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return this.sendError(ws, 'Invalid message format');
    }
    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'ping':
        return this.send(ws, { type: 'pong', ts: Date.now() });

      case 'create_room':
        return this.createRoom(ws, msg);

      case 'join_room':
        return this.joinRoom(ws, msg);

      case 'leave_room':
        this.leaveRoom(ws);
        return this.send(ws, { type: 'left' });

      case 'update_rules': {
        const ctx = this.getPlayerContext(ws);
        if (!ctx) return this.sendError(ws, 'Not in a room');
        if (ctx.room.hostId !== ctx.seat.id) return this.sendError(ws, 'Only the host can change rules');
        if (ctx.room.match) return this.sendError(ws, 'Cannot change rules mid-match');
        ctx.room.rules = sanitizeRules(msg.rules, ctx.room.rules);
        return this.broadcastRoomState(ctx.room);
      }

      case 'add_bot': {
        const ctx = this.getPlayerContext(ws);
        if (!ctx) return this.sendError(ws, 'Not in a room');
        if (ctx.room.hostId !== ctx.seat.id) return this.sendError(ws, 'Only the host can add bots');
        if (ctx.room.match) return this.sendError(ws, 'Cannot add bots mid-match');
        if (ctx.room.seats.length >= MAX_PLAYERS) return this.sendError(ws, 'Table is full');
        this._appendBot(ctx.room, msg.difficulty === 'casual' ? 'casual' : 'smart');
        return this.broadcastRoomState(ctx.room);
      }

      case 'remove_seat': {
        const ctx = this.getPlayerContext(ws);
        if (!ctx) return this.sendError(ws, 'Not in a room');
        if (ctx.room.hostId !== ctx.seat.id) return this.sendError(ws, 'Only the host can remove players');
        if (ctx.room.match) return this.sendError(ws, 'Cannot remove players mid-match');
        const target = ctx.room.seats.findIndex((s) => s.id === msg.targetId);
        if (target === -1 || ctx.room.seats[target].id === ctx.room.hostId) return;
        const removed = ctx.room.seats[target];
        if (removed.ws) {
          this.connections.delete(removed.ws);
          this.send(removed.ws, { type: 'kicked', message: 'You were removed from the room by the host.' });
        }
        ctx.room.seats.splice(target, 1);
        return this.broadcastRoomState(ctx.room);
      }

      case 'swap_seat': {
        const ctx = this.getPlayerContext(ws);
        if (!ctx) return this.sendError(ws, 'Not in a room');
        if (ctx.room.match) return;
        const targetIdx = Number(msg.targetSeatIndex);
        if (!Number.isInteger(targetIdx) || targetIdx < 0 || targetIdx >= ctx.room.seats.length) return;
        if (targetIdx === ctx.seatIndex) return;
        const temp = ctx.room.seats[ctx.seatIndex];
        ctx.room.seats[ctx.seatIndex] = ctx.room.seats[targetIdx];
        ctx.room.seats[targetIdx] = temp;
        return this.broadcastRoomState(ctx.room);
      }

      case 'start_game': {
        const ctx = this.getPlayerContext(ws);
        if (!ctx) return this.sendError(ws, 'Not in a room');
        if (ctx.room.hostId !== ctx.seat.id) return this.sendError(ws, 'Only the host can start the game');
        if (ctx.room.seats.length < 2) {
          return this.sendError(ws, 'Need at least 2 players (or add a bot) to start.');
        }
        // Automatically disable teamMode if fewer than 4 players
        const effectiveRules = { ...ctx.room.rules };
        if (ctx.room.seats.length !== 4) effectiveRules.teamMode = false;

        ctx.room.match = createMatch(
          ctx.room.seats.map((s, idx) => ({
            id: s.id,
            name: s.name,
            isBot: s.isBot,
            botDifficulty: s.botDifficulty,
            connected: s.connected,
            seatIndex: idx,
          })),
          effectiveRules
        );
        this.broadcastRoomState(ctx.room);
        this.scheduleBotTurnIfNeeded(ctx.room);
        return;
      }

      case 'play_tile': {
        const ctx = this.getPlayerContext(ws);
        if (!ctx || !ctx.room.match) return;
        try {
          playTile(
            ctx.room.match,
            ctx.seatIndex,
            String(msg.tileId),
            String(msg.dir),
            { slam: Boolean(msg.slam) }
          );
          this.broadcastRoomState(ctx.room);
          this.scheduleBotTurnIfNeeded(ctx.room);
        } catch (err) {
          this.sendError(ws, err.message);
        }
        return;
      }

      case 'draw_tile': {
        const ctx = this.getPlayerContext(ws);
        if (!ctx || !ctx.room.match) return;
        try {
          drawTile(ctx.room.match, ctx.seatIndex);
          this.broadcastRoomState(ctx.room);
        } catch (err) {
          this.sendError(ws, err.message);
        }
        return;
      }

      case 'pass_turn': {
        const ctx = this.getPlayerContext(ws);
        if (!ctx || !ctx.room.match) return;
        try {
          passTurn(ctx.room.match, ctx.seatIndex);
          this.broadcastRoomState(ctx.room);
          this.scheduleBotTurnIfNeeded(ctx.room);
        } catch (err) {
          this.sendError(ws, err.message);
        }
        return;
      }

      case 'next_round': {
        const ctx = this.getPlayerContext(ws);
        if (!ctx || !ctx.room.match) return;
        if (ctx.room.match.phase !== 'round_end') return;
        startRound(ctx.room.match);
        this.broadcastRoomState(ctx.room);
        this.scheduleBotTurnIfNeeded(ctx.room);
        return;
      }

      case 'rematch': {
        const ctx = this.getMemberContext(ws);
        if (!ctx || !ctx.room.match) return;
        if (ctx.room.match.phase !== 'match_end') return;
        this.clearBotTimer(ctx.room.code);
        const prevMatch = ctx.room.match;
        const changes = this._rotateQueueIntoSeats(ctx.room, prevMatch);
        const effectiveRules = { ...ctx.room.rules };
        if (ctx.room.seats.length !== 4) effectiveRules.teamMode = false;
        ctx.room.match = createMatch(
          ctx.room.seats.map((s, idx) => ({
            id: s.id,
            name: s.name,
            isBot: s.isBot,
            botDifficulty: s.botDifficulty,
            connected: s.connected,
            seatIndex: idx,
          })),
          effectiveRules
        );
        if (changes.length > 0) {
          this.broadcast(ctx.room, () => ({
            type: 'rotation',
            changes,
            ts: Date.now(),
          }));
        }
        this.broadcastRoomState(ctx.room);
        this.scheduleBotTurnIfNeeded(ctx.room);
        return;
      }

      case 'return_lobby': {
        const ctx = this.getMemberContext(ws);
        if (!ctx) return;
        if (ctx.room.hostId !== ctx.member.id) {
          return this.sendError(ws, 'Only the host can return the table to the lobby.');
        }
        this.clearBotTimer(ctx.room.code);
        const prevMatch = ctx.room.match;
        const changes = prevMatch ? this._rotateQueueIntoSeats(ctx.room, prevMatch) : [];
        ctx.room.match = null;
        if (changes.length > 0) {
          this.broadcast(ctx.room, () => ({
            type: 'rotation',
            changes,
            ts: Date.now(),
          }));
        }
        this.broadcastRoomState(ctx.room);
        return;
      }

      case 'join_waitlist': {
        const ctx = this.getMemberContext(ws);
        if (!ctx) return;
        if (!ctx.isSpectator) {
          return this.sendError(ws, 'You are already seated at the table.');
        }
        this._cleanWaitlist(ctx.room);
        if (!ctx.room.waitlist.includes(ctx.member.id)) {
          ctx.room.waitlist.push(ctx.member.id);
        }
        this.broadcastRoomState(ctx.room);
        return;
      }

      case 'leave_waitlist': {
        const ctx = this.getMemberContext(ws);
        if (!ctx) return;
        ctx.room.waitlist = ctx.room.waitlist.filter((id) => id !== ctx.member.id);
        this.broadcastRoomState(ctx.room);
        return;
      }

      case 'emote': {
        const ctx = this.getMemberContext(ws);
        if (!ctx) return;
        const allowed = ['Nice!', 'Ooh +5!', 'Fives!', 'Good luck', 'GG!', 'Whew!'];
        const text = allowed.includes(msg.text) ? msg.text : null;
        if (!text) return;
        this.broadcast(ctx.room, () => ({
          type: 'emote',
          seatIndex: ctx.seatIndex,
          playerId: ctx.member.id,
          playerName: ctx.member.name,
          isSpectator: ctx.isSpectator,
          text,
          ts: Date.now(),
        }));
        return;
      }

      case 'voice_state': {
        const ctx = this.getMemberContext(ws);
        if (!ctx) return;
        ctx.member.micOn = Boolean(msg.enabled);
        this.broadcast(ctx.room, (s) =>
          s.id === ctx.member.id
            ? null
            : {
                type: 'voice_state',
                seatIndex: ctx.seatIndex,
                playerId: ctx.member.id,
                enabled: ctx.member.micOn,
              }
        );
        return;
      }

      case 'voice_signal': {
        const ctx = this.getMemberContext(ws);
        if (!ctx) return;
        const targetId = typeof msg.toPlayerId === 'string' ? msg.toPlayerId : null;
        if (!targetId || targetId === ctx.member.id || !msg.data || typeof msg.data !== 'object') {
          return;
        }
        const target = this._allHumans(ctx.room).find((m) => m.connected && m.id === targetId);
        if (!target || !target.ws) return;
        this.send(target.ws, {
          type: 'voice_signal',
          fromPlayerId: ctx.member.id,
          data: msg.data,
        });
        return;
      }

      default:
        return this.sendError(ws, `Unknown action: ${msg.type}`);
    }
  }

  scheduleBotTurnIfNeeded(room) {
    this.clearBotTimer(room.code);
    const match = room.match;
    if (!match || match.phase !== 'playing') return;

    const currentPlayer = match.players[match.currentTurn];
    if (!currentPlayer || !currentPlayer.isBot) return;

    const delay = Math.max(20, Math.round((850 + Math.random() * 450) * (room.botDelayScale ?? 1)));
    const timer = setTimeout(() => {
      this.botTimers.delete(room.code);
      if (!room.match || room.match.phase !== 'playing') return;
      const seatIndex = room.match.currentTurn;
      const p = room.match.players[seatIndex];
      if (!p || !p.isBot) return;

      const decision = chooseBotAction(room.match, seatIndex);
      try {
        if (decision.action === 'play') {
          playTile(room.match, seatIndex, decision.tileId, decision.dir);
        } else if (decision.action === 'draw') {
          drawTile(room.match, seatIndex);
        } else {
          passTurn(room.match, seatIndex);
        }
      } catch (err) {
        console.error('Bot action error:', err);
      }

      this.broadcastRoomState(room);
      this.scheduleBotTurnIfNeeded(room);
    }, delay);

    this.botTimers.set(room.code, timer);
  }
}
