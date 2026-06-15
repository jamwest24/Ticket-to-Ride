const socket = io();
const $ = (id) => document.getElementById(id);
const STORE_KEY = "ccrails_session";

let BOARD = null;         // {cities, routes, tickets}
let STATE = null;         // latest server view
let session = loadSession();
let claimRoute = null;    // route currently being claimed

const COLOR_HEX = {
  red:"#c8472f", orange:"#df7a2a", yellow:"#e3b62a", green:"#2f8f57",
  blue:"#2f63b0", purple:"#7b4ba8", black:"#2c2c2c", white:"#e9e4d6",
  rainbow:"#888", gray:"#b9ad8d"
};
const COLOR_LABEL = { rainbow:"Loco", white:"White" };

function loadSession(){ try{ return JSON.parse(localStorage.getItem(STORE_KEY)); }catch{ return null; } }
function saveSession(s){ session=s; localStorage.setItem(STORE_KEY, JSON.stringify(s)); }
function clearSession(){ session=null; localStorage.removeItem(STORE_KEY); }

function show(screen){
  document.querySelectorAll(".screen").forEach(s=>s.classList.remove("active"));
  $(screen).classList.add("active");
}
function toast(msg){
  const t=$("toast"); t.textContent=msg; t.classList.add("show");
  clearTimeout(t._tm); t._tm=setTimeout(()=>t.classList.remove("show"),2600);
}

// ---------- boot ----------
fetch("/board").then(r=>r.json()).then(b=>{ BOARD=b; if(session) attemptRejoin(); });

function attemptRejoin(){
  if(!session) return;
  socket.emit("rejoin", session);
}

// ---------- socket events ----------
socket.on("connect", ()=>{ if(session) attemptRejoin(); });
socket.on("joined", ({code, playerId, secret})=>{ saveSession({code, playerId, secret}); });
socket.on("rejoinFailed", ()=>{ clearSession(); show("home"); });
socket.on("errorMsg", (m)=>{ toast(m); $("homeError").textContent=m; $("claimErr").textContent=m; $("ticketModalErr").textContent=m; });
socket.on("state", (s)=>{ STATE=s; render(); });

// ---------- home actions ----------
$("createBtn").onclick = ()=>{
  const name=$("nameInput").value.trim();
  if(!name){ $("homeError").textContent="Enter your name first."; return; }
  $("homeError").textContent="";
  socket.emit("create",{name});
};
$("joinBtn").onclick = ()=>{
  const name=$("nameInput").value.trim();
  const code=$("codeInput").value.trim().toUpperCase();
  if(!name){ $("homeError").textContent="Enter your name first."; return; }
  if(code.length!==4){ $("homeError").textContent="Enter the 4-letter code."; return; }
  $("homeError").textContent="";
  socket.emit("join",{name,code});
};
$("startBtn").onclick = ()=> socket.emit("start");
$("leaveBtn").onclick = ()=>{ clearSession(); show("home"); };
$("newGameBtn").onclick = ()=>{ $("endModal").classList.remove("open"); clearSession(); show("home"); };
$("drawDeckBtn").onclick = ()=> socket.emit("drawBlind");
$("ticketsBtn").onclick = ()=> socket.emit("requestTickets");
$("cancelClaimBtn").onclick = ()=>{ $("claimModal").classList.remove("open"); claimRoute=null; };
$("menuBtn").onclick = ()=> toast(`Game code: ${STATE?STATE.code:""} · share it to add players`);

// ---------- main render ----------
function render(){
  if(!STATE) return;
  if(STATE.phase==="lobby"){ renderLobby(); show("waiting"); return; }
  show("game");
  renderGame();
  if(STATE.phase==="setup") maybeShowInitialTickets();
  if(STATE.phase==="ended") renderEnd();
}

function me(){ return STATE.players.find(p=>p.id===STATE.yourId); }

// ---------- lobby ----------
function renderLobby(){
  $("roomCode").textContent = STATE.code;
  const ul=$("lobbyPlayers"); ul.innerHTML="";
  STATE.players.forEach(p=>{
    const li=document.createElement("li");
    li.innerHTML=`<span class="dot" style="background:${p.color}"></span><strong>${escapeHtml(p.name)}</strong>${p.id===STATE.hostId?' · host':''}`;
    ul.appendChild(li);
  });
  const canStart = STATE.youAreHost && STATE.players.length>=2;
  $("startBtn").style.display = STATE.youAreHost ? "block":"none";
  $("startBtn").disabled = !canStart;
  $("waitHint").textContent = STATE.youAreHost
    ? (canStart?"Press start when everyone has joined.":"Need at least 2 players to start.")
    : "Waiting for the host to start…";
}

// ---------- game ----------
function renderGame(){
  $("gameCode").textContent = STATE.code;
  drawBoard();
  renderPlayers();
  renderFaceUp();
  renderHand();
  renderTickets();
  renderLog();
  $("deckCount").textContent = STATE.deckCount;
  $("ticketCount").textContent = STATE.ticketDeckCount;

  const myTurn = STATE.turnPlayerId===STATE.yourId;
  const turnName = STATE.players.find(p=>p.id===STATE.turnPlayerId)?.name || "";
  let banner = myTurn ? "Your turn" : `${turnName}'s turn`;
  if(STATE.phase==="finalRound") banner = "⏳ Last round · "+banner;
  $("turnBanner").textContent = banner;

  // controls availability
  const acting = myTurn && (STATE.phase==="playing"||STATE.phase==="finalRound");
  const drew = STATE.turnState.drew;
  const locked = STATE.turnState.locked;
  $("drawDeckBtn").disabled = !acting || drew>=2 || locked;
  $("ticketsBtn").disabled = !acting || drew>0 || locked || STATE.ticketDeckCount===0;

  let hint="";
  if(!acting){ hint = STATE.phase==="setup" ? "Choose your tickets to begin." : "Waiting for your turn…"; }
  else if(locked){ hint="Pick which new tickets to keep."; }
  else if(drew===1){ hint="Draw one more card (no face-up locomotive)."; }
  else { hint="Draw cards, claim a route, or take tickets."; }
  $("footHint").textContent=hint;

  // resolve pending tickets drawn mid-game
  const my=me();
  if(my && my.pendingTickets && my.pendingTickets.length && STATE.turnState.locked && myTurn){
    showTicketChooser(my.pendingTickets, 1, false);
  }
}

function renderPlayers(){
  const ul=$("playerList"); ul.innerHTML="";
  STATE.players.forEach(p=>{
    const li=document.createElement("li");
    li.className="pl-row"+(p.id===STATE.turnPlayerId?" turn":"")+(p.connected?"":" off");
    li.innerHTML=`<span class="dot" style="background:${p.color}"></span>
      <span class="nm">${escapeHtml(p.name)}${p.id===STATE.yourId?" (you)":""}</span>
      <span class="tn">🚂${p.trains} ✋${p.handCount}</span>
      <span class="sc">${p.score}</span>`;
    ul.appendChild(li);
  });
}

function renderFaceUp(){
  const wrap=$("faceUp"); wrap.innerHTML="";
  const myTurn = STATE.turnPlayerId===STATE.yourId && (STATE.phase==="playing"||STATE.phase==="finalRound");
  const canDraw = myTurn && STATE.turnState.drew<2 && !STATE.turnState.locked;
  STATE.faceUp.forEach((c,i)=>{
    const d=document.createElement("div");
    const isLoco=c==="rainbow";
    const blockedSecond = isLoco && STATE.turnState.drew===1;
    d.className=`card c-${c}`+(canDraw && !blockedSecond?" click":"");
    d.textContent = isLoco?"★":"";
    if(canDraw && !blockedSecond) d.onclick=()=>socket.emit("drawFaceUp",{index:i});
    wrap.appendChild(d);
  });
}

function renderHand(){
  const wrap=$("hand"); wrap.innerHTML="";
  const my=me(); if(!my||!my.hand){ return; }
  const order=["red","orange","yellow","green","blue","purple","black","white","rainbow"];
  let any=false;
  order.forEach(c=>{
    const n=my.hand[c]||0; if(!n) return; any=true;
    const d=document.createElement("div");
    d.className=`card c-${c}`;
    d.innerHTML = (c==="rainbow"?"★":"")+`<span class="pip">×${n}</span>`;
    wrap.appendChild(d);
  });
  if(!any) wrap.innerHTML='<div style="color:#ffe9c2cc;font-size:13px;align-self:center">No cards yet — draw some!</div>';
}

function renderTickets(){
  const ul=$("myTickets"); ul.innerHTML="";
  const my=me(); if(!my||!my.tickets) return;
  my.tickets.forEach(t=>{
    const li=document.createElement("li");
    let cls="ticket";
    if(STATE.phase==="ended") cls+= t.complete?" done":" fail";
    li.className=cls;
    li.innerHTML=`<span>${cityName(t.from)} → ${cityName(t.to)}</span><span class="pts">${t.points}</span>`;
    ul.appendChild(li);
  });
  if(!my.tickets.length) ul.innerHTML='<li class="hint">No tickets yet.</li>';
}

function renderLog(){
  const ul=$("log"); ul.innerHTML="";
  (STATE.log||[]).slice().reverse().forEach(e=>{
    const li=document.createElement("li"); li.textContent=e.msg; ul.appendChild(li);
  });
}

// ---------- board (SVG) ----------
function cityName(k){ return BOARD.cities[k]?BOARD.cities[k].name:k; }

function drawBoard(){
  const svg=$("board");
  const ns="http://www.w3.org/2000/svg";
  svg.innerHTML="";
  const myTurn = STATE.turnPlayerId===STATE.yourId && (STATE.phase==="playing"||STATE.phase==="finalRound");
  const canClaim = myTurn && STATE.turnState.drew===0 && !STATE.turnState.locked;

  // routes
  BOARD.routes.forEach(rt=>{
    const A=BOARD.cities[rt.a], B=BOARD.cities[rt.b];
    const claimedBy=STATE.routes[rt.id];
    const owner = claimedBy ? STATE.players.find(p=>p.id===claimedBy) : null;
    const g=document.createElementNS(ns,"g");

    // segment ticks along the line
    const dx=(B.x-A.x), dy=(B.y-A.y);
    const segs=rt.length;
    const baseColor = owner ? owner.color : (rt.color==="gray"?"#cdbf9b":(COLOR_HEX[rt.color]));
    for(let s=0;s<segs;s++){
      const t0=(s+0.12)/segs, t1=(s+0.88)/segs;
      const x0=A.x+dx*t0, y0=A.y+dy*t0, x1=A.x+dx*t1, y1=A.y+dy*t1;
      const line=document.createElementNS(ns,"line");
      line.setAttribute("x1",x0);line.setAttribute("y1",y0);
      line.setAttribute("x2",x1);line.setAttribute("y2",y1);
      line.setAttribute("class","seg");
      line.setAttribute("stroke", baseColor);
      if(rt.color==="white" && !owner) line.setAttribute("stroke","#e9e4d6");
      line.setAttribute("opacity", owner?1:0.92);
      g.appendChild(line);
    }
    // hit area
    if(!owner && canClaim){
      const hit=document.createElementNS(ns,"line");
      hit.setAttribute("x1",A.x);hit.setAttribute("y1",A.y);
      hit.setAttribute("x2",B.x);hit.setAttribute("y2",B.y);
      hit.setAttribute("class","route-hit");
      hit.style.cursor="pointer";
      hit.onclick=()=>openClaim(rt);
      g.appendChild(hit);
      g.classList.add("route-claimable");
    }
    svg.appendChild(g);
  });

  // cities
  Object.entries(BOARD.cities).forEach(([k,c])=>{
    const dot=document.createElementNS(ns,"circle");
    dot.setAttribute("cx",c.x);dot.setAttribute("cy",c.y);dot.setAttribute("r",5.5);
    dot.setAttribute("class","city-dot");
    svg.appendChild(dot);
    const label=document.createElementNS(ns,"text");
    label.setAttribute("x",c.x+8);label.setAttribute("y",c.y+3);
    label.setAttribute("class","city-label");
    label.textContent=c.name;
    svg.appendChild(label);
  });
}

// ---------- claim flow ----------
function openClaim(rt){
  claimRoute=rt;
  const my=me();
  $("claimTitle").textContent=`${cityName(rt.a)} → ${cityName(rt.b)}`;
  $("claimSub").textContent=`${rt.length} cars · ${rt.color==="gray"?"any one color":rt.color}`;
  $("claimErr").textContent="";
  const opts=$("claimOptions"); opts.innerHTML="";

  // figure out valid payment options using locomotives as wild
  const loco = my.hand.rainbow||0;
  const candidateColors = rt.color==="gray"
    ? ["red","orange","yellow","green","blue","purple","black","white"]
    : [rt.color];

  const valid=[];
  candidateColors.forEach(col=>{
    const have=my.hand[col]||0;
    // use as many colored as possible/needed, fill remainder with locos
    for(let useLoco=0; useLoco<=Math.min(loco,rt.length); useLoco++){
      const needColored=rt.length-useLoco;
      if(needColored>=0 && have>=needColored){
        valid.push({color:col, colored:needColored, loco:useLoco});
        break; // minimal-loco option per color is enough; offer all-loco separately
      }
    }
  });
  // pure locomotive option
  if(loco>=rt.length) valid.push({color:null, colored:0, loco:rt.length});

  if(!valid.length){
    opts.innerHTML='<p class="hint">You don\'t have the cards for this route yet.</p>';
  } else {
    // de-dup
    const seen=new Set();
    valid.forEach(v=>{
      const key=`${v.color}-${v.colored}-${v.loco}`; if(seen.has(key))return; seen.add(key);
      const div=document.createElement("div"); div.className="claim-opt";
      const sw=document.createElement("div"); sw.className="swatch";
      sw.style.background = v.color?COLOR_HEX[v.color]:COLOR_HEX.rainbow;
      const lbl=document.createElement("div"); lbl.className="lbl";
      let txt=[];
      if(v.colored) txt.push(`${v.colored} ${v.color}`);
      if(v.loco) txt.push(`${v.loco} locomotive${v.loco>1?"s":""}`);
      lbl.textContent="Pay with "+txt.join(" + ");
      div.appendChild(sw); div.appendChild(lbl);
      div.onclick=()=>{
        const payment={ rainbow:v.loco };
        if(v.color) payment[v.color]=v.colored;
        socket.emit("claim",{routeId:rt.id, payment});
        $("claimModal").classList.remove("open"); claimRoute=null;
      };
      opts.appendChild(div);
    });
  }
  $("claimModal").classList.add("open");
}

// ---------- tickets ----------
let ticketMode=null; // 'initial' | 'mid'
function maybeShowInitialTickets(){
  const my=me();
  if(my && !my.ticketsKept && my.pendingTickets && my.pendingTickets.length){
    showTicketChooser(my.pendingTickets, 2, true);
  } else {
    if(ticketMode==='initial') $("ticketModal").classList.remove("open");
  }
}
function showTicketChooser(list, minKeep, initial){
  if($("ticketModal").classList.contains("open") && ticketMode===(initial?'initial':'mid')) {
    // already open, just refresh selection list if same
  }
  ticketMode = initial?'initial':'mid';
  $("ticketModalTitle").textContent = initial?"Choose your destinations":"New destination tickets";
  $("ticketModalSub").textContent = `Keep at least ${minKeep}. Connect the cities to score the points — or lose them.`;
  $("ticketModalErr").textContent="";
  const ul=$("ticketChoices"); ul.innerHTML="";
  const selected=new Set(initial? list.map((_,i)=>i) : [0]); // default: keep all initial / first mid
  list.forEach((t,i)=>{
    const li=document.createElement("li"); li.className="tc"+(selected.has(i)?" sel":"");
    li.innerHTML=`<span class="ck">${selected.has(i)?"✓":""}</span>
      <span class="rt">${cityName(t.from)} → ${cityName(t.to)}</span>
      <span class="pts">${t.points}</span>`;
    li.onclick=()=>{
      if(selected.has(i)) selected.delete(i); else selected.add(i);
      li.classList.toggle("sel");
      li.querySelector(".ck").textContent=selected.has(i)?"✓":"";
    };
    ul.appendChild(li);
  });
  $("confirmTicketsBtn").onclick=()=>{
    if(selected.size<minKeep){ $("ticketModalErr").textContent=`Keep at least ${minKeep}.`; return; }
    const keep=[...selected];
    if(initial) socket.emit("keepInitial",{keep});
    else socket.emit("keepTickets",{keep});
    $("ticketModal").classList.remove("open"); ticketMode=null;
  };
  $("ticketModal").classList.add("open");
}

// ---------- end ----------
function renderEnd(){ renderEndScores(); $("endModal").classList.add("open"); }
function renderEndScores(){
  const ul=$("finalScores"); ul.innerHTML="";
  const sorted=[...STATE.players].sort((a,b)=>b.score-a.score);
  sorted.forEach(p=>{
    const win=STATE.winnerIds.includes(p.id);
    const longest=STATE.longestHolderIds && STATE.longestHolderIds.includes(p.id);
    const li=document.createElement("li"); if(win) li.className="win";
    li.innerHTML=`<span class="dot" style="background:${p.color}"></span>
      <span class="crown">${win?"👑":""}</span>
      <span class="fs-name">${escapeHtml(p.name)}${longest?' 🛤️':''}</span>
      <span class="fs-score">${p.score}</span>`;
    ul.appendChild(li);
  });
}

function escapeHtml(s){ return (s||"").replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
