/* Presina — interfaccia. Usa PresinaCore (regole + stanza) e Net (trasporto). */
(function () {
  'use strict';
  const Core = window.PresinaCore;
  const Net = window.Net;
  const $ = (sel) => document.querySelector(sel);

  const ERRORS = {
    'non-e-il-tuo-turno': 'Non è il tuo turno.',
    'valore-vietato': "Questo numero non è permesso all'ultimo che dichiara.",
    'valore-non-valido': 'Numero non valido.',
    'non-consentito': 'Non puoi farlo da questo telefono.',
    'solo-host': 'Solo chi ha creato la stanza può farlo.',
    'fase-sbagliata': 'Il gioco è già andato avanti.',
    'non-hai-un-posto': 'Prima scegli il tuo nome.',
    'hai-gia-un-posto': 'Hai già un posto.',
    'posto-occupato': 'Questo posto è già occupato.',
    'servono-almeno-2-giocatori': 'Servono almeno 2 giocatori.',
    'partita-gia-iniziata': 'La partita è già iniziata.',
    'file-non-valido': 'Il file salvato non è valido.',
    'niente-da-annullare': 'Non c\'è niente da annullare.',
  };

  /* ---------------- stato dell'app (solo interfaccia) ---------------- */
  // Su Android la memoria e' quella dell'app; nella prova nel browser ogni scheda e' un telefono a se'.
  const area = () => (Net.kind === 'broadcast' ? window.sessionStorage : window.localStorage);
  const store = {
    get(k) { try { return area().getItem(k); } catch (e) { return null; } },
    set(k, v) { try { area().setItem(k, v); } catch (e) { /* niente memoria: pazienza */ } },
  };
  let clientId = store.get('presina.clientId');
  if (!clientId) {
    clientId = 'c' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    store.set('presina.clientId', clientId);
  }

  const app = {
    name: store.get('presina.name') || '',
    role: null, // null | 'host' | 'player'
    room: null, // solo host
    client: null,
    scanning: false,
    hosts: [],
    conn: 'idle', // idle | connecting | connected | lost
    lastHost: null, // {id, name}
    takenFor: null, // giocatore selezionato per inserire le mani prese
    historyOpen: false,
    armed: null, // pulsante distruttivo "armato" (secondo tocco per confermare)
    draft: {}, // testo digitato nei campi (sopravvive ai ridisegni)
    busy: null,
  };

  /* ---------------- utilita' ---------------- */
  const esc = (s) => String(s).replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));
  let toastTimer = null;
  function toast(text) {
    const t = $('#toast');
    t.textContent = text;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 3500);
  }
  const view = () => (app.client && app.client.view) || null;
  const canAct = (pid) => { const v = view(); return !!v && (v.isHost || v.you === pid); };
  const act = (action) => app.client.act(action);

  /* Pulsante distruttivo: il primo tocco lo "arma", il secondo (entro 3 secondi) conferma. */
  function confirmTap(key, fn) {
    if (app.armed === key) { app.armed = null; fn(); return; }
    app.armed = key;
    render();
    setTimeout(() => { if (app.armed === key) { app.armed = null; render(); } }, 3000);
  }

  /* ---------------- collegamento ---------------- */
  function makeClient(send) {
    const c = new Core.Client({ clientId, name: app.name, send });
    c.onChange = () => {
      if (c.lastError) toast(ERRORS[c.lastError] || c.lastError);
      render();
    };
    return c;
  }

  function startHosting() {
    app.role = 'host';
    app.conn = 'connected';
    app.room = new Core.Room({
      send: (peerId, msg) => {
        if (peerId === 'local') app.client.handle(msg);
        else Net.sendToPeer(peerId, msg);
      },
    });
    app.client = makeClient((msg) => app.room.handleMessage('local', msg));
    app.client.join();
    Net.hostStart(app.name, {
      onConnected() { /* il posto si crea quando arriva il messaggio join */ },
      onDisconnected: (peerId) => app.room.peerLeft(peerId),
      onMessage: (peerId, msg) => app.room.handleMessage(peerId, msg),
    });
    render();
  }

  function startScanning() {
    app.role = null;
    app.scanning = true;
    app.hosts = [];
    Net.scanStart((hosts) => {
      app.hosts = hosts;
      // se avevo perso il collegamento, riprovo da solo appena rivedo la stessa stanza
      if (app.conn === 'lost' && app.lastHost) {
        const same = hosts.find((h) => h.name === app.lastHost.name);
        if (same) connectTo(same);
      }
      render();
    });
    render();
  }

  function connectTo(host) {
    app.conn = 'connecting';
    app.lastHost = { id: host.id, name: host.name };
    app.client = makeClient((msg) => Net.sendToHost(msg));
    Net.connect(host.id, {
      onConnected() {
        app.conn = 'connected';
        app.role = 'player';
        app.scanning = false;
        Net.scanStop();
        app.client.join();
        render();
      },
      onMessage: (msg) => app.client.handle(msg),
      onDisconnected() {
        // Collegamento perso: se ero in stanza cerco di rientrare
        if (app.role === 'player') {
          app.conn = 'lost';
          startScanningKeepRole();
        } else {
          app.conn = 'idle';
        }
        render();
      },
      onFailed(reason) {
        app.conn = app.conn === 'lost' ? 'lost' : 'idle';
        if (app.conn !== 'lost') toast('Non sono riuscito a collegarmi alla stanza.');
        render();
      },
    }, app.name);
    render();
  }

  function startScanningKeepRole() {
    app.scanning = true;
    app.hosts = [];
    Net.scanStart((hosts) => {
      app.hosts = hosts;
      if (app.conn === 'lost' && app.lastHost) {
        const same = hosts.find((h) => h.name === app.lastHost.name);
        if (same) connectTo(same);
      }
      render();
    });
  }

  function leave() {
    if (app.role === 'host') Net.hostStop();
    else Net.disconnect();
    Net.scanStop();
    Object.assign(app, { role: null, room: null, client: null, scanning: false, hosts: [], conn: 'idle', lastHost: null, takenFor: null, armed: null });
    render();
  }

  Net.onError = (text) => toast(text);

  /* ---------------- ridisegno ---------------- */
  function render() {
    const root = $('#app');
    const focusId = document.activeElement && document.activeElement.id;
    root.innerHTML = screen();
    if (focusId) {
      const el = document.getElementById(focusId);
      if (el) { el.focus(); if (el.setSelectionRange && el.value) el.setSelectionRange(el.value.length, el.value.length); }
    }
  }

  function screen() {
    const v = view();
    if (app.role === 'host' || (app.role === 'player' && v)) {
      if (!v) return '<div class="card">Avvio…</div>';
      return v.game ? gameScreen(v) : lobbyScreen(v);
    }
    if (app.conn === 'connecting') return `<div class="card"><h2>Mi collego…</h2><p class="note">Resta vicino al telefono che ha creato la stanza.</p><div class="actions"><button class="secondary" data-act="leave">Annulla</button></div></div>`;
    if (app.scanning || app.conn === 'lost') return scanScreen();
    return homeScreen();
  }

  /* ---------------- schermate ---------------- */
  function homeScreen() {
    const demo = Net.kind === 'broadcast' ? '<div class="banner">Modalità prova nel browser: le finestre di questo computer fanno da telefoni.</div>' : '';
    return `${demo}<div class="card"><h1>Presina</h1><p class="sub">Segnapunti per più telefoni</p>
      <label for="name">Il tuo nome</label>
      <input type="text" id="name" maxlength="24" autocomplete="off" value="${esc(app.draft.name ?? app.name)}">
      <div class="actions">
        <button class="primary" data-act="host">Crea una stanza</button>
        <button class="secondary" data-act="join">Unisciti a una stanza</button>
      </div>
      <p class="note" style="margin-top:14px">I telefoni si collegano direttamente tra loro, senza internet e senza rete Wi-Fi. Tienili vicini e lascia attivi Bluetooth e posizione.</p></div>`;
  }

  function scanScreen() {
    const lost = app.conn === 'lost';
    const list = app.hosts.length
      ? app.hosts.map((h) => `<div class="item"><span class="name">${esc(h.name)}</span><button class="primary mini" data-act="joinRoom" data-id="${esc(h.id)}">Entra</button></div>`).join('')
      : '<p class="note">Cerco stanze vicine… Chi crea la stanza deve averla già aperta.</p>';
    return `${lost ? `<div class="banner bad">Collegamento perso. Provo a rientrare nella stanza «${esc(app.lastHost ? app.lastHost.name : '')}»…</div>` : ''}
      <div class="card"><h2>${lost ? 'Riconnessione' : 'Stanze trovate'}</h2><div class="list">${list}</div>
      <div class="actions"><button class="secondary" data-act="leave">${lost ? 'Esci dalla stanza' : 'Indietro'}</button></div></div>`;
  }

  function claimBanner(v) {
    if (v.you) return '';
    const free = v.members.filter((m) => !m.hasPhone || !m.connected);
    if (!free.length) return '<div class="banner">Stai solo guardando: tutti i posti sono occupati.</div>';
    return `<div class="banner">Stai solo guardando. Se uno di questi nomi è il tuo, toccalo:
      <div class="list" style="margin-top:8px">${free.map((m) => `<div class="item"><span class="name">${esc(m.name)}</span><button class="primary mini" data-act="claim" data-id="${m.id}">Sono io</button></div>`).join('')}</div></div>`;
  }

  function lobbyScreen(v) {
    const rows = v.members.map((m, i) => {
      const me = m.id === v.you;
      const dot = m.hasPhone ? `<span class="dot ${m.connected ? 'on' : 'off'}"></span>` : '<span class="dot"></span>';
      const tag = me ? ' <span class="muted tiny">(tu)</span>' : !m.hasPhone ? ' <span class="muted tiny">(senza telefono)</span>' : '';
      const ctl = v.isHost
        ? `<span class="row"><button class="secondary mini" data-act="up" data-id="${m.id}" ${i === 0 ? 'disabled' : ''}>↑</button><button class="secondary mini" data-act="down" data-id="${m.id}" ${i === v.members.length - 1 ? 'disabled' : ''}>↓</button><button class="danger mini" data-act="remove" data-id="${m.id}">✕</button></span>`
        : '';
      return `<div class="item ${me ? 'me' : ''}"><span class="name">${dot}${i + 1}. ${esc(m.name)}${tag}</span>${ctl}</div>`;
    }).join('');
    const hostPart = v.isHost
      ? `<div class="card"><label for="newName">Aggiungi un giocatore senza telefono</label>
          <div class="row"><input type="text" id="newName" maxlength="24" autocomplete="off" value="${esc(app.draft.newName || '')}"><button class="secondary" data-act="addMember">Aggiungi</button></div>
          <p class="note" style="margin-top:10px">Inseriscili <b>nell'ordine di gioco</b> (usa ↑ ↓). Ad ogni round l'ordine delle dichiarazioni ruota, così il primo giocatore cambia.</p>
          <div class="actions"><button class="primary" data-act="start" ${v.members.length < 2 ? 'disabled' : ''}>Inizia partita (${v.members.length} giocatori)</button></div>
          <div class="actions"><button class="secondary" data-act="load">Carica partita salvata</button><button class="danger ${app.armed === 'close' ? 'armed' : ''}" data-act="close">${app.armed === 'close' ? 'Tocca ancora per chiudere' : 'Chiudi stanza'}</button></div></div>`
      : `<div class="card"><p class="note">In attesa che chi ha creato la stanza inizi la partita…</p><div class="actions"><button class="secondary" data-act="leave">Esci</button></div></div>`;
    return `${claimBanner(v)}<div class="card"><h2>Stanza di ${esc(hostName(v))}</h2><div class="list">${rows}</div></div>${hostPart}`;
  }

  function hostName() { return app.role === 'host' ? app.name : app.lastHost ? app.lastHost.name : ''; }

  function numberGrid(max, { selected = null, forbidden = null, action, player }) {
    let html = '<div class="numberGrid">';
    for (let x = 0; x <= max; x++) {
      const bad = x === forbidden;
      html += `<button class="numberBtn ${selected === x ? 'selected' : ''} ${bad ? 'forbidden' : ''}" data-act="${action}" data-player="${player}" data-value="${x}" ${bad ? 'disabled' : ''}>${x}</button>`;
    }
    return html + '</div>';
  }

  function gameScreen(v) {
    const g = v.game;
    const finished = g.phase === 'finished';
    const d = Core.derive(g);
    const header = `<div class="card"><div class="roundHead">
        <div><div class="muted tiny">ROUND</div><div class="big">${finished ? 'Fine' : `${g.roundIndex + 1} / ${g.rounds.length}`}</div></div>
        ${finished ? '' : `<div><div class="muted tiny">CARTE A TESTA</div><div class="big">${d.handSize}</div></div>`}
      </div>
      <div class="actions">
        ${v.isHost
          ? `<button class="secondary" data-act="save">Salva</button>
             <button class="secondary ${app.armed === 'undoRound' ? 'armed' : ''}" data-act="undoRound" ${g.history.length ? '' : 'disabled'}>${app.armed === 'undoRound' ? 'Tocca ancora per annullare' : 'Annulla ultimo round'}</button>
             <button class="danger ${app.armed === 'close' ? 'armed' : ''}" data-act="close">${app.armed === 'close' ? 'Tocca ancora per chiudere' : 'Chiudi stanza'}</button>`
          : '<button class="secondary" data-act="leave">Esci</button>'}
      </div></div>`;
    const lost = app.conn === 'lost' ? '<div class="banner bad">Collegamento perso: provo a rientrare…</div>' : '';
    return `${lost}${claimBanner(v)}${header}${finished ? finishedCard(v, g) : phaseCard(v, g, d)}${standingsCard(v, g)}${historyCard(g)}`;
  }

  const nm = (g, i) => esc(g.players[i].name);

  function phaseCard(v, g, d) {
    const n = g.players.length;
    switch (g.phase) {
      case 'dealer': {
        const dealer = g.players[d.dealer];
        const can = canAct(dealer.id);
        return `<div class="card"><div class="stepTitle">Chi è il mazziere?</div><p class="stepSub">Mescola e distribuisci le carte:</p>
          <div class="currentPlayer">${esc(dealer.name)}</div>
          ${can ? '<div class="actions"><button class="primary" data-act="startRound">Carte distribuite — inizio il round</button></div>'
                : `<p class="note">In attesa di ${esc(dealer.name)}…</p>`}</div>`;
      }

      case 'betting': {
        const cur = d.currentBettor;
        const curP = g.players[cur];
        const mine = v.you === curP.id;
        const can = canAct(curP.id);
        const order = d.order.map((idx, k) => {
          const isCur = k === g.betTurn;
          const b = g.bets[idx];
          return `<div class="item ${isCur ? 'turn' : ''} ${g.players[idx].id === v.you ? 'me' : ''}"><span>${esc(g.players[idx].name)}</span><strong>${b === null ? (isCur ? '…' : '') : b}</strong></div>`;
        }).join('');
        const prevIdx = g.betTurn > 0 ? d.order[g.betTurn - 1] : null;
        const back = prevIdx !== null && canAct(g.players[prevIdx].id)
          ? '<div class="actions"><button class="secondary" data-act="undoBet">Indietro</button></div>' : '';
        const sumInfo = `<div class="sumBox">Somma puntate: <b class="${d.sumBets === d.handSize ? 'sumBad' : 'sumGood'}">${d.sumBets}</b> / ${d.handSize}${d.forbiddenBet !== null ? `<br><span class="tiny">Sei l'ultimo: non puoi dire ${d.forbiddenBet}, perché la somma farebbe ${d.handSize}.</span>` : ''}</div>`;
        return `<div class="card"><div class="stepTitle">Quante mani punti?</div>
          <div class="progress"><div style="width:${Math.max(8, (g.betTurn / n) * 100)}%"></div></div>
          <div class="currentPlayer">${mine ? 'Tocca a te' : `Tocca a ${esc(curP.name)}`}</div>
          ${can ? (mine ? '' : `<p class="stepSub">Inserisci tu la puntata di ${esc(curP.name)}.</p>`) + numberGrid(d.handSize, { forbidden: d.forbiddenBet, action: 'bet', player: curP.id })
                : `<p class="note">In attesa di ${esc(curP.name)}…</p>`}
          ${sumInfo}<div class="list">${order}</div>${back}</div>`;
      }

      case 'play': {
        const order = d.order.map((idx) => `<div class="item ${g.players[idx].id === v.you ? 'me' : ''}"><span>${esc(g.players[idx].name)}</span><strong>${g.bets[idx]}</strong></div>`).join('');
        const lastIdx = d.order[n - 1];
        const back = canAct(g.players[lastIdx].id) ? '<button class="secondary" data-act="undoBet">Indietro</button>' : '';
        return `<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;gap:16px">
            <div><div class="stepTitle">Giocate</div><p class="stepSub">Ora giocate il round.</p></div>
            <div class="big ${d.balance >= 0 ? 'deltaPos' : 'deltaNeg'}" style="font-size:40px">${d.balance > 0 ? '+' : ''}${d.balance}</div></div>
          <div class="list">${order}</div>
          <div class="actions">${back}${v.isHost ? '<button class="primary" data-act="endPlay">Finito — segna le mani prese</button>' : '<p class="note">Quando avete finito, chi ha creato la stanza passa alle mani prese.</p>'}</div></div>`;
      }

      case 'taken':
      case 'review':
        return takenCard(v, g, d);
    }
    return '';
  }

  function takenCard(v, g, d) {
    const review = g.phase === 'review';
    // chi sto modificando: la riga scelta, altrimenti il mio posto
    let sel = app.takenFor && canAct(app.takenFor) ? app.takenFor : v.you;
    const selIdx = g.players.findIndex((p) => p.id === sel);
    const rows = d.order.map((idx) => {
      const p = g.players[idx];
      const t = g.taken[idx];
      const delta = review ? Core.scoreFor(g.bets[idx], t, d.multiplier) : null;
      const cls = delta === null ? '' : delta > 0 ? 'deltaPos' : delta < 0 ? 'deltaNeg' : 'deltaZero';
      const tappable = canAct(p.id);
      return `<div class="item ${p.id === sel ? 'sel' : ''} ${p.id === v.you ? 'me' : ''} ${tappable ? 'tap' : ''}" ${tappable ? `data-act="pickTaken" data-player="${p.id}"` : ''}>
        <span>${esc(p.name)} <span class="muted tiny">punta ${g.bets[idx]}</span></span>
        <span>${t === null ? '<span class="muted">—</span>' : `<strong>${t}</strong>`}${delta === null ? '' : ` <span class="${cls}">${delta >= 0 ? '+' : ''}${delta}</span> <span class="muted tiny">→ ${p.score + delta}</span>`}</span></div>`;
    }).join('');
    const all = g.taken.every((x) => x !== null);
    const ok = d.sumTaken === d.handSize;
    const sumBox = `<div class="sumBox">Mani prese in totale: <b class="${ok ? 'sumGood' : all ? 'sumBad' : 'sumWarn'}">${d.sumTaken}</b> / ${d.handSize}
      ${all && !ok ? '<br><span class="tiny">La somma non torna: controllate i numeri e correggete.</span>' : ''}</div>`;
    const grid = selIdx >= 0
      ? `<p class="stepSub">${sel === v.you ? 'Quante mani hai preso?' : `Mani prese da ${esc(g.players[selIdx].name)}:`}</p>${numberGrid(d.handSize, { selected: g.taken[selIdx], action: 'setTaken', player: sel })}`
      : '<p class="note">Aspetta che i giocatori inseriscano le loro mani prese.</p>';
    return `<div class="card"><div class="stepTitle">${review ? 'Controlla il round' : 'Mani prese'}</div>
      <p class="stepSub">${review ? 'Se tutto è giusto, chi ha creato la stanza applica i punteggi. Per correggere tocca un nome.' : 'Ognuno inserisce le sue. Tocca un nome per scegliere chi modificare.'}</p>
      <div class="list">${rows}</div>${sumBox}${grid}
      ${review ? `<div class="actions">${v.isHost ? '<button class="primary" data-act="apply">Applica punteggi del round</button>' : '<p class="note">In attesa che chi ha creato la stanza applichi i punteggi.</p>'}</div>` : ''}</div>`;
  }

  function finishedCard(v, g) {
    return `<div class="card"><h2>Partita completata 🎉</h2><p class="note">Tutti i round sono stati giocati.</p>
      ${v.isHost ? '<div class="actions"><button class="secondary" data-act="save">Salva</button><button class="secondary" data-act="resetGame">Nuova partita (stessi giocatori)</button></div>' : ''}</div>`;
  }

  function standingsCard(v, g) {
    const st = Core.standings(g);
    const rows = st.map((p) => {
      const m = v.members.find((x) => x.id === p.id);
      const dot = m ? (m.hasPhone ? `<span class="dot ${m.connected ? 'on' : 'off'}"></span>` : '<span class="dot"></span>') : '';
      return `<div class="item ${p.id === v.you ? 'me' : ''}"><div><div class="name">${dot}${p.rank}. ${esc(p.name)}</div>
        <div class="stats"><span class="deltaPos">${p.wins} vittorie</span><span class="deltaNeg">${p.losses} perdite</span></div></div>
        <div class="score">${p.score}</div></div>`;
    }).join('');
    return `<div class="card"><h2>Classifica</h2><div class="list">${rows}</div></div>`;
  }

  function historyCard(g) {
    if (!g.history.length) return '';
    const name = (id) => { const p = g.players.find((x) => x.id === id); return p ? esc(p.name) : '?'; };
    const body = app.historyOpen
      ? `<div style="overflow:auto"><table><thead><tr><th>#</th><th>Carte</th><th>Fase</th><th>Variazioni</th><th>Punteggi</th></tr></thead><tbody>${g.history.slice().reverse().map((h) =>
          `<tr><td>${h.round}</td><td>${h.handSize}</td><td>${h.mult === 2 ? 'x2' : h.pass === 1 ? 'A' : 'D'}</td>
           <td>${h.changes.map((c) => `<span class="${c.delta >= 0 ? 'deltaPos' : 'deltaNeg'}">${name(c.playerId)}: ${c.delta >= 0 ? '+' : ''}${c.delta}</span>`).join('<br>')}</td>
           <td>${h.changes.map((c) => `${name(c.playerId)}: ${c.score}`).join('<br>')}</td></tr>`).join('')}</tbody></table></div>`
      : '';
    return `<div class="card"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Storico round</h2><button class="secondary mini" data-act="toggleHistory">${app.historyOpen ? 'Nascondi' : 'Mostra'}</button></div>${body}</div>`;
  }

  /* ---------------- azioni ---------------- */
  const roomCmd = (msg) => app.client.send(msg); // il client dell'host parla con la sua Room

  const handlers = {
    host() {
      if (!saveName()) return;
      startHosting();
    },
    join() {
      if (!saveName()) return;
      startScanning();
    },
    joinRoom(d) { connectTo({ id: d.id, name: (app.hosts.find((h) => h.id === d.id) || {}).name || '' }); },
    leave() { leave(); },
    close() { confirmTap('close', leave); },

    claim(d) { app.client.claim(d.id); },
    up(d) { roomCmd({ t: 'lobby', op: 'move', id: d.id, dir: -1 }); },
    down(d) { roomCmd({ t: 'lobby', op: 'move', id: d.id, dir: 1 }); },
    remove(d) { roomCmd({ t: 'lobby', op: 'remove', id: d.id }); },
    addMember() {
      const name = (app.draft.newName || '').trim();
      if (!name) return toast('Scrivi il nome del giocatore.');
      app.draft.newName = '';
      roomCmd({ t: 'lobby', op: 'add', name });
    },
    start() { roomCmd({ t: 'start' }); },
    async load() {
      const text = await Platform.openText();
      if (text === null) return;
      try {
        const data = Core.importText(text);
        roomCmd({ t: 'load', names: data.names, state: data.state });
      } catch (e) {
        toast('Impossibile caricare il file: il formato non è valido.');
      }
    },

    startRound() { act({ type: 'startRound' }); },
    bet(d) { act({ type: 'bet', player: d.player, value: Number(d.value) }); },
    undoBet() { act({ type: 'undoBet' }); },
    endPlay() { act({ type: 'endPlay' }); },
    pickTaken(d) { app.takenFor = d.player; render(); },
    setTaken(d) { act({ type: 'setTaken', player: d.player, value: Number(d.value) }); },
    apply() { app.takenFor = null; act({ type: 'applyRound' }); },
    undoRound() { confirmTap('undoRound', () => act({ type: 'undoRound' })); },
    resetGame() { confirmTap('resetGame', () => roomCmd({ t: 'reset' })); },
    toggleHistory() { app.historyOpen = !app.historyOpen; render(); },
    save() {
      const g = view().game;
      const d = new Date();
      const stamp = d.toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
      Platform.saveText('presina-partita-' + stamp + '.txt', Core.exportText(g));
    },
  };

  function saveName() {
    const name = (app.draft.name ?? app.name).trim();
    if (!name) { toast('Scrivi prima il tuo nome.'); return false; }
    app.name = name;
    store.set('presina.name', name);
    return true;
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const h = handlers[b.dataset.act];
    if (h) h(b.dataset);
  });
  document.addEventListener('input', (e) => {
    if (e.target.id === 'name') app.draft.name = e.target.value;
    if (e.target.id === 'newName') app.draft.newName = e.target.value;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.id === 'newName') handlers.addMember();
  });

  // Tasto "indietro" di Android: dentro una stanza non chiude l'app per sbaglio.
  window.__onBack = () => {
    if (app.role) { toast('Usa il pulsante Esci per uscire dalla stanza.'); return true; }
    if (app.scanning || app.conn !== 'idle') { leave(); return true; }
    return false; // schermata iniziale: lascia che l'app vada in background
  };

  // Per i test: stato leggibile dall'esterno
  window.__presina = { app, handlers };

  render();
})();
