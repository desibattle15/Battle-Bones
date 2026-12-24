// Peer-to-peer WebRTC audio chat manager (mesh topology, max 4 players = max 3 peers).
// Signaled strictly over the existing room WebSocket — zero audio passes through the Node server.

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export class VoiceManager {
  constructor({ sendSignal, sendState, onSpeakingChange, onStatusChange, onError }) {
    this.sendSignal = sendSignal;
    this.sendState = sendState;
    this.onSpeakingChange = onSpeakingChange || (() => {});
    this.onStatusChange = onStatusChange || (() => {});
    this.onError = onError || (() => {});

    this.myId = null;
    this.localStream = null;
    this.micOn = false;
    this.peers = new Map(); // peerId -> { pc, audioEl, stream, makingOffer, ignoreOffer, analyser, data, muted, speaking, lastLoud }
    this.knownSeats = [];
    this.locallyMuted = new Set(); // peerIds muted by this user

    this.audioCtx = null;
    this.localAnalyser = null;
    this.localData = null;
    this.localSpeaking = false;
    this.localLastLoud = 0;
    this.levelTimer = null;
    this.requestedPeers = new Set();

    // Hidden container holding remote <audio> elements
    this.audioHost = document.createElement('div');
    this.audioHost.className = 'sr-only';
    this.audioHost.setAttribute('aria-hidden', 'true');
    document.body.appendChild(this.audioHost);
  }

  setMyId(id) {
    this.myId = id;
  }

  isSupported() {
    return Boolean(
      typeof RTCPeerConnection !== 'undefined' &&
        navigator.mediaDevices &&
        typeof navigator.mediaDevices.getUserMedia === 'function'
    );
  }

  _ensureAudioCtx() {
    if (!this.audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      this.audioCtx = new Ctx();
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  _startLevelLoop() {
    if (this.levelTimer) return;
    this.levelTimer = setInterval(() => {
      const now = Date.now();
      let anyActive = false;

      if (this.micOn && this.localAnalyser && this.localData && this.myId) {
        anyActive = true;
        const loud = this._measureRms(this.localAnalyser, this.localData) > 0.032;
        if (loud) this.localLastLoud = now;
        const nextSpeaking = loud || now - this.localLastLoud < 320;
        if (nextSpeaking !== this.localSpeaking) {
          this.localSpeaking = nextSpeaking;
          this.onSpeakingChange(this.myId, nextSpeaking);
        }
      } else if (this.localSpeaking && this.myId) {
        this.localSpeaking = false;
        this.onSpeakingChange(this.myId, false);
      }

      for (const [peerId, peer] of this.peers.entries()) {
        if (peer.analyser && peer.data && !this.locallyMuted.has(peerId)) {
          anyActive = true;
          const loud = this._measureRms(peer.analyser, peer.data) > 0.028;
          if (loud) peer.lastLoud = now;
          const nextSpeaking = loud || now - peer.lastLoud < 320;
          if (nextSpeaking !== peer.speaking) {
            peer.speaking = nextSpeaking;
            this.onSpeakingChange(peerId, nextSpeaking);
          }
        } else if (peer.speaking) {
          peer.speaking = false;
          this.onSpeakingChange(peerId, false);
        }
      }

      if (!anyActive) {
        clearInterval(this.levelTimer);
        this.levelTimer = null;
      }
    }, 120);
  }

  _measureRms(analyser, buf) {
    analyser.getByteTimeDomainData(buf);
    let sumSq = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = (buf[i] - 128) / 128;
      sumSq += v * v;
    }
    return Math.sqrt(sumSq / buf.length);
  }

  _attachAnalyser(stream) {
    const ctx = this._ensureAudioCtx();
    if (!ctx) return null;
    try {
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      return { analyser, data: new Uint8Array(analyser.fftSize) };
    } catch {
      return null;
    }
  }

  async toggleMic() {
    if (this.micOn) {
      this.stopMic();
      return false;
    }
    return this.startMic();
  }

  async startMic() {
    if (this.micOn) return true;
    if (!this.isSupported()) {
      const msg =
        location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1'
          ? 'Microphone chat requires HTTPS (deploy on Render/Railway/Fly.io).'
          : 'Your browser does not support microphone voice chat.';
      this.onError(msg);
      return false;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });

      this.localStream = stream;
      this.micOn = true;

      const meter = this._attachAnalyser(stream);
      if (meter) {
        this.localAnalyser = meter.analyser;
        this.localData = meter.data;
      }
      this._startLevelLoop();
      this.sendState(true);
      this.onStatusChange(true);

      // Add audio track to all existing peer connections & ensure connections to all humans in room
      for (const seat of this.knownSeats) {
        if (seat.isBot || !seat.connected || seat.id === this.myId) continue;
        const peer = this._ensurePeer(seat.id);
        this._attachLocalTrack(peer);
      }
      return true;
    } catch (err) {
      const msg =
        err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError'
          ? 'Microphone permission denied. Allow mic access in your browser settings.'
          : err?.name === 'NotFoundError'
            ? 'No microphone detected on this device.'
            : 'Could not start microphone.';
      this.onError(msg);
      this.micOn = false;
      this.onStatusChange(false);
      return false;
    }
  }

  stopMic() {
    const wasOn = this.micOn;
    this.micOn = false;
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this.localStream = null;
    }
    this.localAnalyser = null;
    this.localData = null;
    if (this.localSpeaking && this.myId) {
      this.localSpeaking = false;
      this.onSpeakingChange(this.myId, false);
    }

    // Remove local senders from peer connections so peers stop receiving silence
    for (const peer of this.peers.values()) {
      for (const sender of peer.pc.getSenders()) {
        if (sender.track) {
          try {
            peer.pc.removeTrack(sender);
          } catch {
            // ignore
          }
        }
      }
    }

    if (wasOn) {
      this.sendState(false);
      this.onStatusChange(false);
    }
  }

  _attachLocalTrack(peer) {
    if (!this.localStream) return;
    const track = this.localStream.getAudioTracks()[0];
    if (!track) return;
    const existing = peer.pc.getSenders().find((s) => s.track && s.track.kind === 'audio');
    if (existing) {
      if (existing.track !== track) existing.replaceTrack(track).catch(() => {});
    } else {
      peer.pc.addTrack(track, this.localStream);
    }
  }

  _ensurePeer(peerId) {
    if (this.peers.has(peerId)) return this.peers.get(peerId);

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const audioEl = document.createElement('audio');
    audioEl.autoplay = true;
    audioEl.playsInline = true;
    audioEl.muted = this.locallyMuted.has(peerId);
    this.audioHost.appendChild(audioEl);

    const peer = {
      id: peerId,
      pc,
      audioEl,
      stream: null,
      makingOffer: false,
      ignoreOffer: false,
      analyser: null,
      data: null,
      speaking: false,
      lastLoud: 0,
    };
    this.peers.set(peerId, peer);

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) {
        this.sendSignal(peerId, { candidate });
      }
    };

    pc.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        this.sendSignal(peerId, { description: pc.localDescription });
      } catch {
        // ignore transient negotiation errors
      } finally {
        peer.makingOffer = false;
      }
    };

    pc.ontrack = ({ track, streams }) => {
      const stream = streams[0] || new MediaStream([track]);
      peer.stream = stream;
      audioEl.srcObject = stream;
      audioEl.muted = this.locallyMuted.has(peerId);
      audioEl.play().catch(() => {});
      const meter = this._attachAnalyser(stream);
      if (meter) {
        peer.analyser = meter.analyser;
        peer.data = meter.data;
        this._startLevelLoop();
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        pc.restartIce?.();
      }
    };

    if (this.micOn && this.localStream) {
      this._attachLocalTrack(peer);
    }

    return peer;
  }

  _closePeer(peerId) {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    this.peers.delete(peerId);
    this.requestedPeers.delete(peerId);
    if (peer.speaking) {
      this.onSpeakingChange(peerId, false);
    }
    try {
      peer.pc.close();
    } catch {
      // ignore
    }
    try {
      peer.audioEl.srcObject = null;
      peer.audioEl.remove();
    } catch {
      // ignore
    }
  }

  syncSeats(seats = []) {
    this.knownSeats = seats;
    const validHumans = new Set(
      seats.filter((s) => !s.isBot && s.connected && s.id !== this.myId).map((s) => s.id)
    );

    // Close peers who left or became bots
    for (const peerId of [...this.peers.keys()]) {
      if (!validHumans.has(peerId)) {
        this._closePeer(peerId);
      }
    }

    for (const seat of seats) {
      if (seat.isBot || !seat.connected || seat.id === this.myId) continue;
      if (this.micOn) {
        const peer = this._ensurePeer(seat.id);
        this._attachLocalTrack(peer);
      } else if (seat.micOn && !this.peers.has(seat.id) && !this.requestedPeers.has(seat.id)) {
        // Late joiner or mic-off listener requests offer from active speaker
        this.requestedPeers.add(seat.id);
        this.sendSignal(seat.id, { requestOffer: true });
      }
    }
  }

  async handleSignal(fromPlayerId, data) {
    if (!fromPlayerId || !data || fromPlayerId === this.myId) return;

    // Active speaker asked to re-send offer to a newcomer/listener
    if (data.requestOffer) {
      if (!this.micOn || !this.localStream) return;
      const peer = this._ensurePeer(fromPlayerId);
      this._attachLocalTrack(peer);
      try {
        peer.makingOffer = true;
        const offer = await peer.pc.createOffer();
        await peer.pc.setLocalDescription(offer);
        this.sendSignal(fromPlayerId, { description: peer.pc.localDescription });
      } catch {
        // ignore
      } finally {
        peer.makingOffer = false;
      }
      return;
    }

    const peer = this._ensurePeer(fromPlayerId);
    const pc = peer.pc;
    const polite = String(this.myId) < String(fromPlayerId);

    try {
      if (data.description) {
        const desc = data.description;
        const offerCollision =
          desc.type === 'offer' && (peer.makingOffer || pc.signalingState !== 'stable');
        peer.ignoreOffer = !polite && offerCollision;
        if (peer.ignoreOffer) return;

        await pc.setRemoteDescription(desc);
        if (desc.type === 'offer') {
          await pc.setLocalDescription();
          this.sendSignal(fromPlayerId, { description: pc.localDescription });
        }
      } else if (data.candidate) {
        try {
          await pc.addIceCandidate(data.candidate);
        } catch (err) {
          if (!peer.ignoreOffer) throw err;
        }
      }
    } catch {
      // Ignore stale ICE / SDP races during rapid toggle
    }
  }

  handleRemoteVoiceState(playerId, enabled) {
    if (!playerId || playerId === this.myId) return;
    if (!enabled) {
      this.requestedPeers.delete(playerId);
      const peer = this.peers.get(playerId);
      if (peer && peer.speaking) {
        peer.speaking = false;
        this.onSpeakingChange(playerId, false);
      }
    } else if (!this.micOn && !this.peers.has(playerId)) {
      this.requestedPeers.add(playerId);
      this.sendSignal(playerId, { requestOffer: true });
    }
  }

  isPeerMuted(peerId) {
    return this.locallyMuted.has(peerId);
  }

  togglePeerMute(peerId) {
    if (this.locallyMuted.has(peerId)) {
      this.locallyMuted.delete(peerId);
    } else {
      this.locallyMuted.add(peerId);
    }
    const peer = this.peers.get(peerId);
    const muted = this.locallyMuted.has(peerId);
    if (peer) {
      peer.audioEl.muted = muted;
      if (muted && peer.speaking) {
        peer.speaking = false;
        this.onSpeakingChange(peerId, false);
      }
    }
    return muted;
  }

  destroy() {
    this.stopMic();
    for (const peerId of [...this.peers.keys()]) {
      this._closePeer(peerId);
    }
    this.requestedPeers.clear();
    this.locallyMuted.clear();
    this.knownSeats = [];
    if (this.levelTimer) {
      clearInterval(this.levelTimer);
      this.levelTimer = null;
    }
  }
}
