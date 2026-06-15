import { CITIES, ROUTES, TICKETS, CITY_KEYS } from "./map.js";

const TRAIN_COLORS = ["red", "orange", "yellow", "green", "blue", "purple", "black", "white"];
const PLAYER_COLORS = ["#c8472f", "#2f8f57", "#2f63b0", "#d49a1a", "#7b4ba8"];
const PLAYER_NAMES_FALLBACK = ["Red", "Green", "Blue", "Gold", "Purple"];
const ROUTE_POINTS = { 1: 1, 2: 2, 3: 4, 4: 7, 5: 10, 6: 15 };
const START_TRAINS = 45;

const routeById = Object.fromEntries(ROUTES.map(r => [r.id, r]));

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function buildDeck() {
  const deck = [];
  for (const c of TRAIN_COLORS) for (let i = 0; i < 12; i++) deck.push(c);
  for (let i = 0; i < 14; i++) deck.push("rainbow"); // locomotives / wilds
  return shuffle(deck);
}

function emptyHand() {
  const h = {};
  for (const c of TRAIN_COLORS) h[c] = 0;
  h.rainbow = 0;
  return h;
}

export class GameRoom {
  constructor(code) {
    this.code = code;
    this.phase = "lobby"; // lobby | setup | playing | finalRound | ended
    this.players = [];
    this.hostId = null;
    this.deck = [];
    this.discard = [];
    this.faceUp = [];
    this.ticketDeck = [];
    this.routes = {}; // routeId -> playerId
    this.turnIndex = 0;
    this.turnState = { drew: 0, locked: false }; // drew = train cards drawn this turn
    this.finalRoundLeft = null;
    this.log = [];
    this.winnerIds = [];
    this.createdAt = Date.now();
    this.lastActive = Date.now();
  }

  // ---------- lobby ----------
  addPlayer(name) {
    if (this.phase !== "lobby") return { error: "Game already started." };
    if (this.players.length >= 5) return { error: "Room is full (5 players max)." };
    const id = "p" + Math.random().toString(36).slice(2, 9);
    const secret = Math.random().toString(36).slice(2, 12);
    const idx = this.players.length;
    const player = {
      id, secret,
      name: (name || "").trim().slice(0, 16) || PLAYER_NAMES_FALLBACK[idx],
      color: PLAYER_COLORS[idx],
      connected: true,
      hand: emptyHand(),
      trains: START_TRAINS,
      tickets: [],
      pendingTickets: [],
      claimedRoutes: [],
      score: 0,
      ticketsKept: false
    };
    this.players.push(player);
    if (!this.hostId) this.hostId = id;
    this.touch();
    return { player };
  }

  getPlayer(id) { return this.players.find(p => p.id === id); }
  current() { return this.players[this.turnIndex]; }

  start(byId) {
    if (byId !== this.hostId) return { error: "Only the host can start the game." };
    if (this.phase !== "lobby") return { error: "Already started." };
    if (this.players.length < 2) return { error: "Need at least 2 players." };

    this.deck = buildDeck();
    this.discard = [];
    this.faceUp = [];
    this.ticketDeck = shuffle([...TICKETS]);

    for (const p of this.players) {
      for (let i = 0; i < 4; i++) this.giveCard(p);
      p.pendingTickets = this.drawTickets(3);
      p.ticketsKept = false;
    }
    for (let i = 0; i < 5; i++) this.faceUp.push(this.deck.pop());
    this.normalizeFaceUp();

    this.turnIndex = 0;
    this.phase = "setup";
    this.pushLog("Game starting — everyone choose your destination tickets.");
    this.touch();
    return { ok: true };
  }

  // ---------- deck helpers ----------
  giveCard(p) {
    const c = this.drawCardFromDeck();
    if (c) p.hand[c] = (p.hand[c] || 0) + 1;
  }
  drawCardFromDeck() {
    if (this.deck.length === 0) {
      if (this.discard.length === 0) return null;
      this.deck = shuffle(this.discard);
      this.discard = [];
    }
    return this.deck.pop();
  }
  drawTickets(n) {
    const out = [];
    for (let i = 0; i < n; i++) {
      if (this.ticketDeck.length === 0) break;
      out.push(this.ticketDeck.shift());
    }
    return out;
  }
  normalizeFaceUp() {
    // refill to 5
    while (this.faceUp.length < 5) {
      const c = this.drawCardFromDeck();
      if (!c) break;
      this.faceUp.push(c);
    }
    // if 3+ locomotives showing, reshuffle the 5
    let guard = 0;
    while (this.faceUp.filter(c => c === "rainbow").length >= 3 &&
           (this.deck.length + this.discard.length) >= 5 && guard < 10) {
      this.discard.push(...this.faceUp);
      this.faceUp = [];
      for (let i = 0; i < 5; i++) {
        const c = this.drawCardFromDeck();
        if (!c) break;
        this.faceUp.push(c);
      }
      guard++;
    }
  }

  // ---------- setup phase ----------
  keepInitialTickets(playerId, keepIndices) {
    if (this.phase !== "setup") return { error: "Not in setup." };
    const p = this.getPlayer(playerId);
    if (!p || p.ticketsKept) return { error: "Already chosen." };
    const keep = (keepIndices || []).filter(i => i >= 0 && i < p.pendingTickets.length);
    if (keep.length < 2) return { error: "Keep at least 2 tickets to start." };
    const kept = [];
    p.pendingTickets.forEach((tk, i) => {
      if (keep.includes(i)) kept.push({ ...tk, complete: false });
      else this.ticketDeck.push(tk);
    });
    p.tickets.push(...kept);
    p.pendingTickets = [];
    p.ticketsKept = true;
    this.pushLog(`${p.name} is ready.`);

    if (this.players.every(pl => pl.ticketsKept)) {
      this.phase = "playing";
      this.turnIndex = 0;
      this.turnState = { drew: 0, locked: false };
      this.pushLog(`Game on! ${this.current().name} goes first.`);
    }
    this.touch();
    return { ok: true };
  }

  // ---------- turn actions ----------
  isTurn(playerId) {
    return (this.phase === "playing" || this.phase === "finalRound") &&
           this.current() && this.current().id === playerId;
  }

  drawTrainBlind(playerId) {
    if (!this.isTurn(playerId)) return { error: "Not your turn." };
    if (this.turnState.locked) return { error: "Finish your turn first." };
    if (this.turnState.drew >= 2) return { error: "You've already drawn." };
    const c = this.drawCardFromDeck();
    if (!c) return { error: "No cards left to draw." };
    const p = this.current();
    p.hand[c]++;
    this.turnState.drew++;
    this.pushLog(`${p.name} drew a card from the deck.`);
    if (this.turnState.drew >= 2) this.endTurn();
    this.touch();
    return { ok: true };
  }

  drawTrainFaceUp(playerId, index) {
    if (!this.isTurn(playerId)) return { error: "Not your turn." };
    if (this.turnState.locked) return { error: "Finish your turn first." };
    if (this.turnState.drew >= 2) return { error: "You've already drawn." };
    if (index < 0 || index >= this.faceUp.length) return { error: "Invalid card." };
    const card = this.faceUp[index];
    if (!card) return { error: "No card there." };
    if (card === "rainbow" && this.turnState.drew === 1)
      return { error: "Can't take a face-up locomotive as your second draw." };

    const p = this.current();
    p.hand[card]++;
    this.faceUp[index] = this.drawCardFromDeck() || null;
    this.faceUp = this.faceUp.filter(c => c !== null);
    this.normalizeFaceUp();

    if (card === "rainbow") {
      this.turnState.drew = 2;
      this.pushLog(`${p.name} took a face-up locomotive.`);
    } else {
      this.turnState.drew++;
      this.pushLog(`${p.name} took a face-up ${card} card.`);
    }
    if (this.turnState.drew >= 2) this.endTurn();
    this.touch();
    return { ok: true };
  }

  // payment: { color: count, ..., rainbow: count }
  claimRoute(playerId, routeId, payment) {
    if (!this.isTurn(playerId)) return { error: "Not your turn." };
    if (this.turnState.drew > 0) return { error: "You already drew cards this turn." };
    if (this.turnState.locked) return { error: "Finish your turn first." };
    const route = routeById[routeId];
    if (!route) return { error: "Unknown route." };
    if (this.routes[routeId]) return { error: "That route is already claimed." };

    const p = this.current();
    if (p.trains < route.length) return { error: "Not enough trains left." };

    payment = payment || {};
    const rainbow = payment.rainbow || 0;
    const colorCounts = {};
    let colored = 0;
    for (const k of Object.keys(payment)) {
      if (k === "rainbow") continue;
      const n = payment[k] || 0;
      if (n <= 0) continue;
      colorCounts[k] = n;
      colored += n;
    }
    const total = colored + rainbow;
    if (total !== route.length) return { error: `That route needs exactly ${route.length} cards.` };

    const usedColors = Object.keys(colorCounts);
    if (route.color === "gray") {
      if (usedColors.length > 1) return { error: "Gray routes need a single color (plus locomotives)." };
    } else {
      if (usedColors.length > 1 || (usedColors.length === 1 && usedColors[0] !== route.color))
        return { error: `This route is ${route.color}. Use ${route.color} cards or locomotives.` };
    }
    // verify hand
    for (const c of usedColors) {
      if ((p.hand[c] || 0) < colorCounts[c]) return { error: "You don't have those cards." };
    }
    if ((p.hand.rainbow || 0) < rainbow) return { error: "You don't have that many locomotives." };

    // pay
    for (const c of usedColors) { p.hand[c] -= colorCounts[c]; for (let i = 0; i < colorCounts[c]; i++) this.discard.push(c); }
    for (let i = 0; i < rainbow; i++) { p.hand.rainbow--; this.discard.push("rainbow"); }

    this.routes[routeId] = p.id;
    p.claimedRoutes.push(routeId);
    p.trains -= route.length;
    const pts = ROUTE_POINTS[route.length] || 0;
    p.score += pts;
    this.pushLog(`${p.name} claimed ${CITIES[route.a].name} → ${CITIES[route.b].name} (+${pts}).`);
    this.endTurn();
    this.touch();
    return { ok: true };
  }

  requestTickets(playerId) {
    if (!this.isTurn(playerId)) return { error: "Not your turn." };
    if (this.turnState.drew > 0) return { error: "You already drew train cards this turn." };
    if (this.turnState.locked) return { error: "Finish your turn first." };
    const p = this.current();
    if (this.ticketDeck.length === 0) return { error: "No destination tickets left." };
    p.pendingTickets = this.drawTickets(3);
    this.turnState.locked = true; // must resolve before ending
    this.pushLog(`${p.name} is looking at new destination tickets.`);
    this.touch();
    return { ok: true };
  }

  keepDrawnTickets(playerId, keepIndices) {
    if (!this.isTurn(playerId)) return { error: "Not your turn." };
    const p = this.current();
    if (!p.pendingTickets.length) return { error: "No tickets to keep." };
    const keep = (keepIndices || []).filter(i => i >= 0 && i < p.pendingTickets.length);
    if (keep.length < 1) return { error: "Keep at least 1 ticket." };
    p.pendingTickets.forEach((tk, i) => {
      if (keep.includes(i)) p.tickets.push({ ...tk, complete: false });
      else this.ticketDeck.push(tk);
    });
    p.pendingTickets = [];
    this.turnState.locked = false;
    this.pushLog(`${p.name} kept ${keep.length} ticket(s).`);
    this.endTurn();
    this.touch();
    return { ok: true };
  }

  // ---------- turn flow ----------
  endTurn() {
    const finishing = this.current();
    // trigger final round when a player drops to <= 2 trains
    if (this.phase === "playing" && finishing.trains <= 2 && this.finalRoundLeft === null) {
      this.finalRoundLeft = this.players.length; // everyone gets one more turn
      this.phase = "finalRound";
      this.pushLog(`Last round! ${finishing.name} is down to ${finishing.trains} trains.`);
    }
    if (this.phase === "finalRound") {
      this.finalRoundLeft--;
      if (this.finalRoundLeft <= 0) { this.finishGame(); return; }
    }
    this.turnIndex = (this.turnIndex + 1) % this.players.length;
    this.turnState = { drew: 0, locked: false };
    this.pushLog(`It's ${this.current().name}'s turn.`);
  }

  // ---------- scoring ----------
  adjacencyFor(playerId) {
    const adj = {};
    for (const rid of (this.getPlayer(playerId).claimedRoutes)) {
      const route = routeById[rid];
      (adj[route.a] = adj[route.a] || []).push({ to: route.b, rid, len: route.length });
      (adj[route.b] = adj[route.b] || []).push({ to: route.a, rid, len: route.length });
    }
    return adj;
  }
  connected(playerId, from, to) {
    const adj = this.adjacencyFor(playerId);
    const seen = new Set([from]);
    const stack = [from];
    while (stack.length) {
      const n = stack.pop();
      if (n === to) return true;
      for (const e of (adj[n] || [])) if (!seen.has(e.to)) { seen.add(e.to); stack.push(e.to); }
    }
    return false;
  }
  longestTrail(playerId) {
    const adj = this.adjacencyFor(playerId);
    let best = 0;
    const dfs = (node, used, total) => {
      if (total > best) best = total;
      for (const e of (adj[node] || [])) {
        if (used.has(e.rid)) continue;
        used.add(e.rid);
        dfs(e.to, used, total + e.len);
        used.delete(e.rid);
      }
    };
    for (const city of CITY_KEYS) if (adj[city]) dfs(city, new Set(), 0);
    return best;
  }

  finishGame() {
    let bestLongest = 0;
    const longestByPlayer = {};
    for (const p of this.players) {
      // tickets
      for (const tk of p.tickets) {
        const done = this.connected(p.id, tk.from, tk.to);
        tk.complete = done;
        p.score += done ? tk.points : -tk.points;
      }
      const lt = this.longestTrail(p.id);
      longestByPlayer[p.id] = lt;
      if (lt > bestLongest) bestLongest = lt;
    }
    const longestHolders = this.players.filter(p => longestByPlayer[p.id] === bestLongest && bestLongest > 0);
    for (const p of longestHolders) p.score += 10;

    let max = -Infinity;
    for (const p of this.players) if (p.score > max) max = p.score;
    let winners = this.players.filter(p => p.score === max);
    if (winners.length > 1) {
      const maxT = Math.max(...winners.map(p => p.tickets.filter(t => t.complete).length));
      winners = winners.filter(p => p.tickets.filter(t => t.complete).length === maxT);
    }
    this.winnerIds = winners.map(p => p.id);
    this.longestHolderIds = longestHolders.map(p => p.id);
    this.phase = "ended";
    this.pushLog("Game over! Final scores are in.");
  }

  // ---------- misc ----------
  pushLog(msg) {
    this.log.push({ t: Date.now(), msg });
    if (this.log.length > 60) this.log.shift();
  }
  touch() { this.lastActive = Date.now(); }

  // ---------- serialization (state sent to a specific player) ----------
  view(forPlayerId) {
    const youAreHost = forPlayerId === this.hostId;
    return {
      code: this.code,
      phase: this.phase,
      hostId: this.hostId,
      youAreHost,
      yourId: forPlayerId,
      turnPlayerId: this.current() ? this.current().id : null,
      turnState: this.turnState,
      faceUp: this.faceUp,
      deckCount: this.deck.length,
      discardCount: this.discard.length,
      ticketDeckCount: this.ticketDeck.length,
      finalRoundLeft: this.finalRoundLeft,
      winnerIds: this.winnerIds,
      longestHolderIds: this.longestHolderIds || [],
      routes: this.routes,
      log: this.log.slice(-14),
      players: this.players.map(p => {
        const mine = p.id === forPlayerId;
        return {
          id: p.id,
          name: p.name,
          color: p.color,
          connected: p.connected,
          trains: p.trains,
          score: p.score,
          handCount: Object.values(p.hand).reduce((a, b) => a + b, 0),
          ticketCount: p.tickets.length + (mine ? 0 : 0),
          ticketsKept: p.ticketsKept,
          // private data only for the owner:
          hand: mine ? p.hand : undefined,
          tickets: mine || this.phase === "ended" ? p.tickets : undefined,
          pendingTickets: mine ? p.pendingTickets : undefined
        };
      })
    };
  }

  serialize() {
    return JSON.stringify({
      code: this.code, phase: this.phase, players: this.players, hostId: this.hostId,
      deck: this.deck, discard: this.discard, faceUp: this.faceUp, ticketDeck: this.ticketDeck,
      routes: this.routes, turnIndex: this.turnIndex, turnState: this.turnState,
      finalRoundLeft: this.finalRoundLeft, log: this.log, winnerIds: this.winnerIds,
      longestHolderIds: this.longestHolderIds || [], createdAt: this.createdAt, lastActive: this.lastActive
    });
  }
  static deserialize(str) {
    const o = JSON.parse(str);
    const g = new GameRoom(o.code);
    Object.assign(g, o);
    return g;
  }
}

export { ROUTE_POINTS, START_TRAINS, TRAIN_COLORS };
