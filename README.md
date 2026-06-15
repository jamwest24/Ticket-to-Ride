# Cross-Country Rails 🚂

A real-time, multiplayer train-route board game you can play across the country —
on a computer or an iPhone. Collect colored train cards, claim routes between cities,
and complete secret destination tickets. Inspired by classic rail-network board games;
the map, routes, and artwork here are all original.

Games **stay alive when the browser is refreshed** — the server holds the authoritative
game state and your browser quietly reconnects you using a saved session.

## How to play
1. One person taps **Create a game** and shares the 4-letter code.
2. Everyone else enters the code + their name and taps **Join**.
3. The host taps **Start** (2–5 players).
4. Choose your destination tickets, then on your turn either **draw 2 train cards**,
   **claim a route** (tap a route on the map), or **draw new destination tickets**.
5. When someone is down to 2 trains, everyone gets one last turn. Highest score wins
   (completed tickets add points, unfinished ones subtract; longest continuous route = +10).

## Run it locally
```bash
npm install
npm start
# open http://localhost:3000
```

## Deploy to Render (same flow as before)
1. Push this folder to a new **GitHub** repo.
2. In Render, click **New → Web Service** and connect that repo.
3. Settings:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** Free is fine for playing with family.
4. Render gives you a public URL (e.g. `https://cross-country-rails.onrender.com`).
   Share it — anyone, in any state, can open it and join with the code.

### Notes on "staying active"
- **Browser refresh / phone locking:** fully handled. Your session is saved in the
  browser and the server keeps the game, so you reconnect right where you left off.
- **Render free tier spin-down:** free services sleep after ~15 min of no traffic and
  the first visit afterward takes a few seconds to wake. Active games are also written
  to `data/rooms.json` so a wake-up restores them. (Render's free disk is wiped on a new
  *deploy*, so finish a game before pushing new code.) Upgrading to a paid instance
  removes the spin-down entirely.

## Project layout
```
server.js          Express + Socket.IO server, rooms, reconnection, persistence
game/engine.js     All game rules, turns, and scoring (no UI)
game/map.js        The board: cities, routes, destination tickets
public/index.html  App shell (lobby + game screens)
public/style.css   Styling, responsive for desktop + iPhone
public/client.js   Browser logic: board rendering, actions, reconnect
```

## Tweaking the game
- **Map / routes / tickets:** edit `game/map.js`. Add cities (with x/y for the SVG),
  routes (`a`, `b`, color, length), and tickets (`from`, `to`, points).
- **Rules** (starting trains, scoring, deck size): top of `game/engine.js`.
