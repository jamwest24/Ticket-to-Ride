import express from "express";
import http from "http";
import { Server } from "socket.io";
import { fileURLToPath } from "url";
import path from "path";
import fs from "fs";
import { GameRoom } from "./game/engine.js";
import { CITIES, ROUTES, TICKETS } from "./game/map.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_req, res) => res.send("ok"));
app.get("/board", (_req, res) => res.json({ cities: CITIES, routes: ROUTES, tickets: TICKETS }));

// ---------- persistence (best-effort; survives refresh + same-instance restart) ----------
const DATA_DIR = path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "rooms.json");
const rooms = new Map(); // code -> GameRoom
let saveTimer = null;

function loadRooms() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
      for (const [code, str] of Object.entries(raw)) {
        try {
          const g = GameRoom.deserialize(str);
          g.players.forEach(p => (p.connected = false));
          rooms.set(code, g);
        } catch {}
      }
      console.log(`Restored ${rooms.size} room(s) from disk.`);
    }
  } catch (e) { console.warn("Could not load rooms:", e.message); }
}
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      const out = {};
      for (const [code, g] of rooms) out[code] = g.serialize();
      fs.writeFileSync(DATA_FILE, JSON.stringify(out));
    } catch (e) { console.warn("Save failed:", e.message); }
  }, 800);
}

// purge stale rooms (24h since last activity)
setInterval(() => {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  let changed = false;
  for (const [code, g] of rooms) if (g.lastActive < cutoff) { rooms.delete(code); changed = true; }
  if (changed) scheduleSave();
}, 60 * 60 * 1000);

function makeCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;
  do { code = Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join(""); }
  while (rooms.has(code));
  return code;
}

// broadcast tailored state to every connected player in a room
function broadcast(room) {
  for (const p of room.players) {
    if (p.connected && p.socketId) io.to(p.socketId).emit("state", room.view(p.id));
  }
  scheduleSave();
}

io.on("connection", (socket) => {
  socket.data.roomCode = null;
  socket.data.playerId = null;

  const fail = (msg) => socket.emit("errorMsg", msg);
  const ok = (room) => { broadcast(room); };

  socket.on("create", ({ name }) => {
    const code = makeCode();
    const room = new GameRoom(code);
    const res = room.addPlayer(name);
    if (res.error) return fail(res.error);
    rooms.set(code, room);
    res.player.socketId = socket.id;
    socket.join(code);
    socket.data.roomCode = code;
    socket.data.playerId = res.player.id;
    socket.emit("joined", { code, playerId: res.player.id, secret: res.player.secret });
    ok(room);
  });

  socket.on("join", ({ code, name }) => {
    code = (code || "").toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) return fail("No game with that code.");
    const res = room.addPlayer(name);
    if (res.error) return fail(res.error);
    res.player.socketId = socket.id;
    socket.join(code);
    socket.data.roomCode = code;
    socket.data.playerId = res.player.id;
    socket.emit("joined", { code, playerId: res.player.id, secret: res.player.secret });
    ok(room);
  });

  // reconnect after a browser refresh or network drop
  socket.on("rejoin", ({ code, playerId, secret }) => {
    code = (code || "").toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) return socket.emit("rejoinFailed");
    const p = room.getPlayer(playerId);
    if (!p || p.secret !== secret) return socket.emit("rejoinFailed");
    p.connected = true;
    p.socketId = socket.id;
    socket.join(code);
    socket.data.roomCode = code;
    socket.data.playerId = playerId;
    room.pushLog(`${p.name} reconnected.`);
    socket.emit("joined", { code, playerId: p.id, secret: p.secret });
    ok(room);
  });

  const withRoom = (fn) => (payload) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return fail("You're not in a game.");
    const res = fn(room, socket.data.playerId, payload || {});
    if (res && res.error) return fail(res.error);
    broadcast(room);
  };

  socket.on("start", withRoom((room, pid) => room.start(pid)));
  socket.on("keepInitial", withRoom((room, pid, d) => room.keepInitialTickets(pid, d.keep)));
  socket.on("drawBlind", withRoom((room, pid) => room.drawTrainBlind(pid)));
  socket.on("drawFaceUp", withRoom((room, pid, d) => room.drawTrainFaceUp(pid, d.index)));
  socket.on("claim", withRoom((room, pid, d) => room.claimRoute(pid, d.routeId, d.payment)));
  socket.on("requestTickets", withRoom((room, pid) => room.requestTickets(pid)));
  socket.on("keepTickets", withRoom((room, pid, d) => room.keepDrawnTickets(pid, d.keep)));

  socket.on("disconnect", () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const p = room.getPlayer(socket.data.playerId);
    if (p) {
      p.connected = false;
      p.socketId = null;
      room.pushLog(`${p.name} disconnected.`);
      // if everyone left a lobby that never started, drop it
      if (room.phase === "lobby" && room.players.every(pl => !pl.connected)) {
        rooms.delete(room.code);
        scheduleSave();
        return;
      }
      broadcast(room);
    }
  });
});

loadRooms();
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Cross-Country Rails running on port ${PORT}`));
