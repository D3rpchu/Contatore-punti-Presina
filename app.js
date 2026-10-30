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
    'solo-host': 'Solo chi ha creato la stanza può farlo.',
    'non-consentito': 'Non puoi farlo da questo telefono.',
    'una-persona-per-telefono': 'Per giocare con le carte serve un telefono collegato per ogni giocatore, un giocatore a testa.',
    'non-e-il-tuo-turno': 'Non è il tuo turno.',
    'carta-non-in-mano': 'Quella carta non è nella tua mano.',
    'devi-rispondere-al-seme': 'Devi giocare una carta del seme della mano, se ce l\'hai.',
    'gia-iniziato': 'Sono già state giocate delle carte.',
    'automatico': 'Con le carte le prese si contano da sole.',
    'fase-sbagliata': 'Il gioco è già andato avanti.',
    'non-hai-un-posto': 'Prima scegli il tuo nome.',
    'hai-gia-un-posto': 'Hai già un posto.',
    'posto-occupato': 'Questo posto è già occupato.',
    'servono-almeno-2-giocatori': 'Servono almeno 2 giocatori.',
    'partita-gia-iniziata': 'La partita è già iniziata.',
    'file-non-valido': 'Il file salvato non è valido.',
    'niente-da-annullare': 'Non c\'è niente da annullare.',
    'aspetta-gli-altri': 'Il mazziere sceglie per ultimo: aspetta gli altri.',
    'ordine-non-valido': 'Ordine dei giocatori non valido.',
    'round-non-valido': 'Il round non è valido per questo numero di giocatori.',
    'punteggio-non-valido': 'I punteggi devono essere numeri interi.',
    'ultimo-posto': 'Non puoi togliere il tuo unico posto.',
    'giocatore-sconosciuto': 'Giocatore non trovato.',
    'partita-finita': 'La partita è finita.',
    'mazzo-troppo-piccolo': 'Il mazzo ha meno carte dei giocatori: scegli un mazzo più grande.',
    'mazzo-non-valido': 'Numero di carte non valido.',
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
    tab: 'partita', // partita | classifica | storico
    betFor: null, // giocatore selezionato per scegliere la puntata
    takenFor: null, // giocatore selezionato per inserire le mani prese
    table: null, // editor di mazziere/ordine: { order:[id...], dealer:id }
    fromScores: false, // modulo "riprendi da punteggi"
    lastKey: null, // per tornare in cima a ogni cambiamento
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
  const mineOf = (v) => (v && v.mine) || [];
  const canAct = (pid) => {
    const v = view();
    if (!v) return false;
    if (mineOf(v).includes(pid)) return true;
    const m = v.members.find((x) => x.id === pid);
    return !!(v.isHost && m && !(m.hasPhone && m.connected)); // l'host copre i posti senza telefono
  };
  // nessun telefono collegato controlla questo giocatore?
  const unattended = (v, pid) => { const m = v.members.find((x) => x.id === pid); return !m || !(m.hasPhone && m.connected); };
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
    Object.assign(app, { role: null, room: null, client: null, scanning: false, hosts: [], conn: 'idle', lastHost: null, takenFor: null, betFor: null, table: null, fromScores: false, tab: 'partita', lastKey: null, armed: null });
    render();
  }

  Net.onError = (text) => toast(text);

  /* ---------------- ridisegno ---------------- */
  // Chiave della "schermata": quando cambia (partita che avanza, cambio scheda o schermata) si torna in cima.
  function scrollKey() {
    const v = view();
    if (!(app.role === 'host' || (app.role === 'player' && v))) return 'fuori:' + app.conn + ':' + app.scanning;
    if (!v) return 'attesa';
    if (!v.game) return 'lobby:' + app.fromScores;
    return ['partita', app.tab, v.game.version, app.table ? 'tavolo' : ''].join('|');
  }

  function render() {
    const root = $('#app');
    const focusId = document.activeElement && document.activeElement.id;
    root.innerHTML = screen();
    document.body.classList.toggle('hasTabs', !!(view() && view().game && (app.role === 'host' || app.role === 'player')));
    if (focusId) {
      const el = document.getElementById(focusId);
      if (el) {
        el.focus();
        try { if (el.value) el.setSelectionRange(el.value.length, el.value.length); } catch (e) { /* campo numerico: niente cursore */ }
      }
    }
    const key = scrollKey();
    if (key !== app.lastKey) { app.lastKey = key; window.scrollTo(0, 0); }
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
    if (Net.kind === 'ws') {
      return `<div class="card"><h1>PPresina</h1><p class="sub">Segnapunti</p>
        <label for="name">Il tuo nome</label>
        <input type="text" id="name" maxlength="24" autocomplete="off" value="${esc(app.draft.name ?? app.name)}">
        <div class="actions"><button class="primary" data-act="join">Entra nella stanza</button></div>
        <p class="note" style="margin-top:14px">Sei collegato dal browser al telefono che ha creato la stanza. Resta sulla stessa rete Wi-Fi.</p></div>`;
    }
    const demo = Net.kind === 'broadcast' ? '<div class="banner">Modalità prova nel browser: le finestre di questo computer fanno da telefoni.</div>' : '';
    return `${demo}<div class="card"><h1>PPresina</h1><p class="sub">Segnapunti per più telefoni</p>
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
    if (mineOf(v).length) return '';
    const free = v.members.filter((m) => !m.hasPhone || !m.connected);
    if (!free.length) return '<div class="banner">Stai solo guardando: tutti i posti sono occupati.</div>';
    return `<div class="banner">Stai solo guardando. Se uno di questi nomi è il tuo, toccalo:
      <div class="list" style="margin-top:8px">${free.map((m) => `<div class="item"><span class="name">${esc(m.name)}</span><button class="primary mini" data-act="claim" data-id="${m.id}">Sono io</button></div>`).join('')}</div></div>`;
  }

  // Link e QR per entrare da browser (iPhone o qualsiasi telefono) sulla stessa rete Wi-Fi / hotspot.
  function inviteCard() {
    if (!window.AndroidNearby || !window.AndroidNearby.getLinks || typeof qrcode !== 'function') return '';
    let links = [];
    try { links = JSON.parse(window.AndroidNearby.getLinks() || '[]'); } catch (e) { links = []; }
    if (!links.length) {
      return `<div class="card"><h2>Invita da browser</h2><p class="note">Per invitare con un link (anche iPhone) collega questo telefono al Wi-Fi, oppure attiva l'hotspot, poi riapri questa schermata.</p></div>`;
    }
    const idx = Math.min(app.linkIdx || 0, links.length - 1);
    const url = links[idx];
    let svg = '';
    try { const q = qrcode(0, 'M'); q.addData(url); q.make(); svg = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); } catch (e) { svg = ''; }
    const more = links.length > 1 ? `<div class="actions"><button class="secondary mini" data-act="nextLink">Altro indirizzo (${idx + 1}/${links.length})</button></div>` : '';
    return `<div class="card"><h2>Invita da browser</h2>
      <p class="note">Chi inquadra il QR o apre il link entra dal browser, senza installare l'app. Deve stare sullo stesso Wi-Fi o collegato all'hotspot di questo telefono.</p>
      <div class="qr">${svg}</div>
      <div class="sumBox" style="word-break:break-all"><b>${esc(url)}</b></div>
      <div class="actions"><button class="secondary" data-act="copyLink" data-url="${esc(url)}">Copia link</button><button class="secondary" data-act="shareLink" data-url="${esc(url)}">Condividi</button></div>${more}</div>`;
  }

  function lobbyScreen(v) {
    if (app.fromScores && v.isHost) return fromScoresScreen(v);
    const mine = mineOf(v);
    const rows = v.members.map((m, i) => {
      const isMine = mine.includes(m.id);
      const dot = m.hasPhone ? `<span class="dot ${m.connected ? 'on' : 'off'}"></span>` : '<span class="dot"></span>';
      const tag = isMine ? ' <span class="muted tiny">(questo telefono)</span>' : !m.hasPhone ? ' <span class="muted tiny">(senza telefono)</span>' : '';
      let ctl = '';
      if (v.isHost) {
        ctl = `<span class="row"><button class="secondary mini" data-act="up" data-id="${m.id}" ${i === 0 ? 'disabled' : ''}>↑</button><button class="secondary mini" data-act="down" data-id="${m.id}" ${i === v.members.length - 1 ? 'disabled' : ''}>↓</button><button class="${v.firstDealer === m.id ? 'primary' : 'secondary'} mini" data-act="dealer" data-id="${m.id}">${v.firstDealer === m.id ? '✓ Mazziere' : 'Mazziere'}</button><button class="danger mini" data-act="remove" data-id="${m.id}">✕</button></span>`;
      } else if (isMine && mine.length > 1) {
        ctl = `<button class="danger mini" data-act="removeLocal" data-id="${m.id}">✕</button>`;
      }
      return `<div class="item ${isMine ? 'me' : ''}"><span class="name">${dot}${i + 1}. ${esc(m.name)}${tag}</span>${ctl}</div>`;
    }).join('');
    const addBox = `<div class="card"><label for="newName">Aggiungi un'altra persona che gioca da questo telefono</label>
        <div class="row"><input type="text" id="newName" maxlength="24" autocomplete="off" value="${esc(app.draft.newName || '')}"><button class="secondary" data-act="addMember">Aggiungi</button></div>
        <p class="note" style="margin-top:10px">Ogni persona sceglierà la propria chiamata da questo telefono.</p></div>`;
    const nPl = v.members.length;
    const debugBtn = v.isHost ? `<div class="actions"><button class="secondary mini" data-act="debug">${app.debug ? 'Nascondi debug' : 'Debug'}</button></div>` : '';
    const deckRow = v.isHost && !app.debug
      ? debugBtn
      : v.isHost
      ? `${debugBtn}<div class="sumBox"><div class="muted tiny">CARTE DEL MAZZO</div>
          <div class="actions" style="margin-top:8px">${[40, 20, 12, 8].map((c) => `<button class="${v.deck === c ? 'primary' : 'secondary'}" data-act="deck" data-value="${c}" ${c < nPl ? 'disabled' : ''}>${c}</button>`).join('')}</div>
          <p class="note" style="margin:8px 0 0">${nPl >= 2 ? `${Core.roundsFor(nPl, v.deck).length} round` : 'Servono almeno 2 giocatori'}${v.deck !== 40 ? ' — <b>mazzo ridotto, per provare</b>' : ' — partita normale'}</p></div>`
      : v.deck !== 40 ? `<div class="banner">Mazzo ridotto per provare: ${v.deck} carte.</div>` : '';
    const cardsBox = v.isHost
      ? `<div class="sumBox"><div class="muted tiny">CARTE NELL'APP</div>
          <div class="actions" style="margin-top:8px"><button class="${v.cardsMode ? 'primary' : 'secondary'}" data-act="cards" data-value="${v.cardsMode ? 'off' : 'on'}" ${!v.cardsOk && !v.cardsMode ? 'disabled' : ''}>${v.cardsMode ? '✓ Si gioca con le carte nell\'app' : 'Gioca con le carte nell\'app'}</button></div>
          <p class="note" style="margin:8px 0 0">${v.cardsOk ? 'Le carte le distribuisce l\'app e le prese si contano da sole.' : 'Serve un telefono collegato per ogni giocatore, un giocatore a testa (niente persone aggiunte sullo stesso telefono).'}</p></div>` : '';
    const hostPart = v.isHost
      ? `<div class="card">${deckRow}${cardsBox}<p class="note">Metti i giocatori <b>nell'ordine di gioco</b> (usa ↑ ↓). Ad ogni round il mazziere cambia; prima di cominciare potrai anche sceglierlo.</p>
          <div class="actions"><button class="primary" data-act="start" ${v.members.length < 2 ? 'disabled' : ''}>Inizia partita (${v.members.length} giocatori)</button></div>
          <div class="actions"><button class="secondary" data-act="load">Carica partita salvata</button><button class="secondary" data-act="fromScoresOpen" ${v.members.length < 2 ? 'disabled' : ''}>Riprendi da punteggi</button></div>
          <div class="actions"><button class="danger ${app.armed === 'close' ? 'armed' : ''}" data-act="close">${app.armed === 'close' ? 'Tocca ancora per chiudere' : 'Chiudi stanza'}</button></div></div>`
      : `<div class="card"><p class="note">In attesa che chi ha creato la stanza inizi la partita…</p><div class="actions"><button class="secondary" data-act="leave">Esci</button></div></div>`;
    return `${claimBanner(v)}${v.isHost ? '' : deckRow}${!v.isHost && v.cardsMode ? '<div class="banner">Si gioca con le carte nell\'app: ognuno dal suo telefono.</div>' : ''}${v.isHost ? inviteCard() : ''}<div class="card"><h2>Stanza di ${esc(hostName(v))}</h2><div class="list">${rows}</div></div>${mine.length ? addBox : ''}${hostPart}`;
  }

  // Modulo "riprendi da punteggi": ultimo round finito + totale di ogni giocatore (nell'ordine della lobby).
  function fromScoresScreen(v) {
    const total = Core.roundsFor(v.members.length, v.deck).length;
    const scores = app.draft.scores || {};
    const rows = v.members.map((m) => `<div class="item"><label for="score-${m.id}" style="margin:0;font-weight:800;font-size:16px;color:inherit">${esc(m.name)}</label>
        <input type="number" id="score-${m.id}" data-draft="score:${m.id}" inputmode="numeric" step="1" placeholder="0" value="${esc(scores[m.id] ?? '')}" style="width:110px"></div>`).join('');
    return `<div class="card"><h2>Riprendi da punteggi</h2>
      <p class="note">Scrivi l'ultimo round finito e il totale di ogni giocatore: lo storico riparte da qui. I punti possono essere anche negativi.</p>
      <label for="lastRound" style="margin-top:12px">Ultimo round finito (0 = nessuno, al massimo ${total})</label>
      <input type="number" id="lastRound" data-draft="lastRound" inputmode="numeric" min="0" max="${total}" step="1" placeholder="0" value="${esc(app.draft.lastRound ?? '')}">
      <div class="list" style="margin-top:14px">${rows}</div>
      <p class="note" style="margin-top:10px">Dopo potrai scegliere chi fa il mazziere e controllare l'ordine.</p>
      <div class="actions"><button class="primary" data-act="fromScoresGo">Riprendi la partita</button><button class="secondary" data-act="fromScoresClose">Annulla</button></div></div>`;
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

  /* ---------------- partita: tre schede ---------------- */
  function gameScreen(v) {
    const g = v.game;
    const lost = app.conn === 'lost' ? '<div class="banner bad">Collegamento perso: provo a rientrare…</div>' : '';
    let body;
    if (app.tab === 'classifica') body = standingsTab(v, g);
    else if (app.tab === 'storico') body = historyTab(g);
    else body = playTab(v, g);
    const tab = (id, label) => `<button class="${app.tab === id ? 'on' : ''}" data-act="tab" data-tab="${id}">${label}</button>`;
    return `${lost}${claimBanner(v)}${body}<nav class="tabs">${tab('classifica', 'Classifica')}${tab('partita', 'Partita')}${tab('storico', 'Storico')}</nav>`;
  }

  const nm = (g, i) => esc(g.players[i].name);

  /* ---- carte ---- */
  const SUIT_SYM = { d: '♦', c: '♥', s: '♠', b: '♣' };
  const SUIT_NAME = { d: 'denari', c: 'coppe', s: 'spade', b: 'bastoni' };
  const RANK_SHORT = { A: 'A', R: 'Re', Q: 'Ca', F: 'Fa' };
  const RANK_NAME = { A: 'Asso', 3: 'Tre', R: 'Re', Q: 'Cavallo', F: 'Fante', 7: 'Sette', 6: 'Sei', 5: 'Cinque', 4: 'Quattro', 2: 'Due' };
  const cardName = (c) => `${RANK_NAME[c.slice(1)]} di ${SUIT_NAME[c[0]]}`;
  const cardFace = (c) => `<span class="pcard s-${c[0]}" title="${cardName(c)}"><b>${RANK_SHORT[c[1]] || c[1]}</b><i>${SUIT_SYM[c[0]]}</i></span>`;
  const sortHand = (hand) => hand.slice().sort((a, b) => Core.SUITS.indexOf(a[0]) - Core.SUITS.indexOf(b[0]) || Core.RANKS.indexOf(b[1]) - Core.RANKS.indexOf(a[1]));

  function trumpBox(g) {
    const c = g.cards;
    return c.trumpCard
      ? `<div class="sumBox">Briscola: ${cardFace(c.trumpCard)} <b>${cardName(c.trumpCard)}</b></div>`
      : '<div class="sumBox"><b>Nessuna briscola.</b> In ogni mano vale come briscola il seme della prima carta giocata.</div>';
  }

  // La mia mano. Le carte giocabili sono cliccabili solo quando e' il mio turno.
  function myHand(v, g, legal, myTurn) {
    const me = mineOf(v)[0];
    if (g.cards.blind) {
      // ultimo round: si vedono le carte degli altri, non la propria
      const others = g.players.filter((p) => p.id !== me && g.cards.hands[p.id] && g.cards.hands[p.id].length)
        .map((p) => `<div class="tcard"><div class="muted tiny">${esc(p.name)}</div>${g.cards.hands[p.id].map(cardFace).join('')}</div>`).join('');
      const play = myTurn && g.cards.handCounts[me] ? `<div class="actions"><button class="primary" data-act="playCard" data-player="${me}">Gioca la tua carta</button></div>` : '';
      return `<div class="sumBox"><div class="muted tiny">ULTIMO ROUND, A OCCHI CHIUSI: vedi le carte degli altri, non la tua</div><div class="trick">${others}</div>${play}</div>`;
    }
    const hand = me && g.cards.hands[me] ? sortHand(g.cards.hands[me]) : [];
    if (!hand.length) return '';
    const btns = hand.map((c) => legal
      ? `<button class="pcard s-${c[0]}" data-act="playCard" data-player="${me}" data-card="${c}" title="${cardName(c)}" ${legal.includes(c) ? '' : 'disabled'}><b>${RANK_SHORT[c[1]] || c[1]}</b><i>${SUIT_SYM[c[0]]}</i></button>`
      : cardFace(c)).join('');
    return `<div class="sumBox"><div class="muted tiny">LE TUE CARTE</div><div class="handRow">${btns}</div></div>`;
  }

  function cardsPlayCard(v, g, d) {
    const c = g.cards;
    const me = mineOf(v)[0];
    const turnId = g.players[d.turn].id;
    const myTurn = !!me && me === turnId;
    const legal = myTurn ? Core.legalCards(c.trick, c.hands[me] || []) : [];
    const rows = d.order.map((idx) => `<div class="item ${canAct(g.players[idx].id) ? 'me' : ''} ${g.players[idx].id === turnId ? 'sel' : ''}">
        <span>${esc(g.players[idx].name)}${idx === d.dealer ? ' <span class="muted tiny">mazziere</span>' : ''}</span>
        <span><b>${g.taken[idx]}</b> <span class="muted tiny">prese su ${g.bets[idx]} chiamate</span></span></div>`).join('');
    const nameOf = (id) => { const p = g.players.find((x) => x.id === id); return p ? esc(p.name) : '?'; };
    const table = c.trick.length
      ? `<div class="trick">${c.trick.map((t) => `<div class="tcard"><div class="muted tiny">${nameOf(t.player)}</div>${cardFace(t.card)}</div>`).join('')}</div>`
      : '<p class="note">Nessuna carta sul tavolo: apre chi tocca.</p>';
    const last = c.lastTrick
      ? `<div class="sumBox"><div class="muted tiny">ULTIMA PRESA — la prende ${nameOf(c.lastTrick.winner)}</div><div class="trick">${c.lastTrick.cards.map((t) => `<div class="tcard"><div class="muted tiny">${nameOf(t.player)}</div>${cardFace(t.card)}</div>`).join('')}</div></div>` : '';
    const seated = v.isHost || !!me;
    const back = seated && !c.trick.length && !c.trickNo ? '<div class="actions"><button class="secondary" data-act="undoBet">Cambia le chiamate</button></div>' : '';
    const turnLine = myTurn
      ? `<div class="banner">Tocca a te${c.trick.length ? `: rispondi al seme (${SUIT_NAME[c.trick[0].card[0]]}) se ce l'hai` : ': apri tu la mano'}.</div>`
      : `<p class="note">Tocca a <b>${nameOf(turnId)}</b>.</p>`;
    return `<div class="card"><div class="stepTitle">Presa ${c.trickNo + 1} di ${d.handSize}</div>${trumpBox(g)}${turnLine}${table}
      <div class="list">${rows}</div></div>${last}${myHand(v, g, legal, myTurn)}${back}`;
  }

  function playTab(v, g) {
    const finished = g.phase === 'finished';
    const d = Core.derive(g);
    const mine = mineOf(v);
    const who = mine.length > 1
      ? `<div class="note" style="margin-top:8px">Da questo telefono giocano: ${mine.map((id) => { const p = g.players.find((x) => x.id === id); return p ? `<b>${esc(p.name)}</b>` : ''; }).join(', ')}</div>` : '';
    const header = `<div class="card"><div class="roundHead">
        <div><div class="muted tiny">ROUND</div><div class="big">${finished ? 'Fine' : `${g.roundIndex + 1} / ${g.rounds.length}`}</div></div>
        ${finished ? '' : `<div><div class="muted tiny">CARTE A TESTA</div><div class="big">${d.handSize}</div></div>`}
      </div>${who}${g.deck !== 40 ? `<div class="note" style="margin-top:8px">Mazzo ridotto (prova): ${g.deck} carte</div>` : ''}</div>`;
    return `${header}${finished ? finishedCard(v, g) : phaseCard(v, g, d)}`;
  }

  function phaseCard(v, g, d) {
    const n = g.players.length;
    switch (g.phase) {
      case 'dealer': {
        if (app.table && v.isHost) return tableEditor(v, g, d);
        const dealer = g.players[d.dealer];
        const can = canAct(dealer.id);
        const resumed = g.base && !g.history.length && g.roundIndex === g.base.rounds
          ? `<div class="banner">Partita ripresa dopo il round ${g.base.rounds}. ${v.isHost ? 'Controlla chi fa il mazziere e l\'ordine dei giocatori.' : ''}</div>` : '';
        const first = g.players[d.order[0]];
        return `${resumed}<div class="card"><div class="stepTitle">Chi è il mazziere?</div><p class="stepSub">Mescola e distribuisci le carte:</p>
          <div class="currentPlayer">${esc(dealer.name)}</div>
          <p class="note">Dichiara per primo: ${esc(first.name)}</p>
          ${can ? '<div class="actions"><button class="primary" data-act="startRound">Carte distribuite — inizio il round</button></div>'
                : `<p class="note">In attesa di ${esc(dealer.name)}…</p>`}
          ${v.isHost ? '<div class="actions"><button class="secondary" data-act="openTable">Cambia mazziere o ordine</button></div>' : ''}</div>`;
      }

      case 'betting':
        return bettingCard(v, g, d);

      case 'play': {
        if (g.cards && g.cards.on) return cardsPlayCard(v, g, d);
        const order = d.order.map((idx) => `<div class="item ${canAct(g.players[idx].id) ? 'me' : ''}"><span>${esc(g.players[idx].name)}${idx === d.dealer ? ' <span class="muted tiny">mazziere</span>' : ''}</span><strong>${g.bets[idx]}</strong></div>`).join('');
        const seated = v.isHost || mineOf(v).length > 0;
        const back = seated ? '<button class="secondary" data-act="undoBet">Cambia le chiamate</button>' : '';
        const dc = dealerControl(v, g, d);
        return `${dc.warn}<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;gap:16px">
            <div><div class="stepTitle">Giocate</div><p class="stepSub">Ora giocate il round.</p></div>
            <div class="big ${d.balance >= 0 ? 'deltaPos' : 'deltaNeg'}" style="font-size:40px">${d.balance > 0 ? '+' : ''}${d.balance}</div></div>
          <div class="list">${order}</div>
          <div class="sumBox">Totale chiamate: <b>${d.sumBets}</b> / ${d.handSize}</div>
          <div class="actions">${back}${dc.can ? '<button class="primary" data-act="endPlay">Finito — segna le prese</button>' : `<p class="note">Il round lo chiude ${esc(dc.dp.name)}, il mazziere.</p>`}</div></div>`;
      }

      case 'taken':
      case 'review':
        return takenCard(v, g, d);
    }
    return '';
  }

  // Una riga per giocatore con i numeri direttamente sotto il nome: modificabili solo i miei, gli altri si vedono.
  function playerRows(v, g, d, { kind, values, canEdit, extra }) {
    return d.order.map((idx) => {
      const p = g.players[idx];
      const val = values[idx];
      const mine = canAct(p.id);
      const edit = mine && canEdit(idx);
      const head = `<div class="prHead"><span class="name">${esc(p.name)}${idx === d.dealer ? ' <span class="muted tiny">mazziere</span>' : ''}</span>${extra(idx, val)}</div>`;
      const grid = edit
        ? numberGrid(d.handSize, { selected: val, forbidden: kind === 'bet' && idx === d.dealer ? d.forbiddenBet : null, action: kind === 'bet' ? 'bet' : 'setTaken', player: p.id })
        : '';
      return `<div class="item col ${mine ? 'me' : ''}">${head}${grid}</div>`;
    }).join('');
  }

  function bettingCard(v, g, d) {
    const n = g.players.length;
    const chosen = g.bets.filter((x) => x !== null).length;
    const dealerP = g.players[d.dealer];
    const rows = playerRows(v, g, d, {
      kind: 'bet', values: g.bets,
      canEdit: (idx) => idx !== d.dealer || d.dealerReady,
      extra: (idx, val) => val !== null ? `<strong>${val}</strong>` : idx === d.dealer && !d.dealerReady ? '<span class="muted tiny">per ultimo</span>' : '<span class="muted">…</span>',
    });
    const warn = d.forbiddenBet !== null
      ? `<br><span class="tiny">Il mazziere (${esc(dealerP.name)}) non può dire ${d.forbiddenBet}, perché la somma farebbe ${d.handSize}.</span>`
      : !d.dealerReady ? `<br><span class="tiny">Il mazziere (${esc(dealerP.name)}) sceglie per ultimo, quando hanno scelto gli altri.</span>` : '';
    const sumInfo = `<div class="sumBox">Somma puntate: <b class="${d.sumBets === d.handSize ? 'sumBad' : 'sumGood'}">${d.sumBets}</b> / ${d.handSize}${warn}</div>`;
    const spect = mineOf(v).length || v.isHost ? '' : '<p class="note">Stai guardando: aspetta che i giocatori scelgano.</p>';
    const cardsPart = g.cards && g.cards.on ? `${trumpBox(g)}${myHand(v, g, null, false)}` : '';
    return `${cardsPart}<div class="card"><div class="stepTitle">Chiamate</div>
      <p class="stepSub">Ognuno sceglie la sua, in qualsiasi ordine. Si va avanti quando hanno scelto tutti (${chosen}/${n}). Per cambiare, tocca un altro numero.</p>
      <div class="progress"><div style="width:${Math.max(6, (chosen / n) * 100)}%"></div></div>
      <div class="list">${rows}</div>${sumInfo}${spect}</div>`;
  }

  // Avviso se nessun telefono collegato controlla il mazziere (che e' chi fa avanzare il round).
  function dealerControl(v, g, d) {
    const dp = g.players[d.dealer];
    const can = canAct(dp.id);
    const warn = unattended(v, dp.id) && !v.isHost
      ? `<div class="banner bad">⚠️ Nessun dispositivo sta controllando il mazziere (${esc(dp.name)}). Chi è ${esc(dp.name)} tocchi il suo nome in alto per prenderlo.</div>`
      : unattended(v, dp.id) && v.isHost ? `<div class="banner">Nessun telefono controlla il mazziere (${esc(dp.name)}): vai avanti tu da host.</div>` : '';
    return { can, warn, dp };
  }

  function takenCard(v, g, d) {
    const review = g.phase === 'review';
    const rows = playerRows(v, g, d, {
      kind: 'taken', values: g.taken, canEdit: () => !(g.cards && g.cards.on),
      extra: (idx, t) => {
        const delta = review ? Core.scoreFor(g.bets[idx], t, d.multiplier) : null;
        const cls = delta === null ? '' : delta > 0 ? 'deltaPos' : delta < 0 ? 'deltaNeg' : 'deltaZero';
        return `<span><span class="muted tiny">chiamata ${g.bets[idx]}</span> ${t === null ? '<span class="muted">—</span>' : `<strong>${t}</strong>`}${delta === null ? '' : ` <span class="${cls}">${delta >= 0 ? '+' : ''}${delta}</span>`}</span>`;
      },
    });
    const all = g.taken.every((x) => x !== null);
    const ok = d.sumTaken === d.handSize;
    const sumBox = `<div class="sumBox">Prese in totale: <b class="${ok ? 'sumGood' : all ? 'sumBad' : 'sumWarn'}">${d.sumTaken}</b> / ${d.handSize}
      ${all && !ok ? '<br><span class="tiny">La somma non torna: controllate i numeri e correggete.</span>' : ''}</div>`;
    const dc = dealerControl(v, g, d);
    return `${review ? dc.warn : ''}<div class="card"><div class="stepTitle">${review ? 'Controlla il round' : 'Prese'}</div>
      <p class="stepSub">${review ? (g.cards && g.cards.on ? 'Le prese sono state contate in automatico. Il mazziere applica i punteggi.' : 'Se tutto è giusto, il mazziere applica i punteggi. Per correggere tocca un altro numero.') : 'Ognuno inserisce le sue, in qualsiasi ordine.'}</p>
      <div class="list">${rows}</div>${sumBox}
      ${review ? `<div class="actions">${dc.can ? '<button class="primary" data-act="apply">Applica punteggi</button>' : `<p class="note">Il mazziere (${esc(dc.dp.name)}) applica i punteggi.</p>`}</div>` : ''}</div>`;
  }

  // Scelta di mazziere e ordine a mano (solo host, tra un round e l'altro): i punti restano agli stessi giocatori.
  function tableEditor(v, g, d) {
    const t = app.table;
    const nameOf = (id) => { const p = g.players.find((x) => x.id === id); return p ? esc(p.name) : '?'; };
    const n = t.order.length;
    const rows = t.order.map((id, i) => `<div class="item ${t.dealer === id ? 'sel' : ''}"><span class="name">${i + 1}. ${nameOf(id)}</span>
        <span class="row"><button class="secondary mini" data-act="tableUp" data-id="${id}" ${i === 0 ? 'disabled' : ''}>↑</button><button class="secondary mini" data-act="tableDown" data-id="${id}" ${i === n - 1 ? 'disabled' : ''}>↓</button>
        <button class="${t.dealer === id ? 'primary' : 'secondary'} mini" data-act="tableDealer" data-id="${id}">${t.dealer === id ? '✓ Mazziere' : 'Mazziere'}</button></span></div>`).join('');
    const di = t.order.indexOf(t.dealer);
    const first = t.order[(di + 1) % n];
    return `<div class="card"><div class="stepTitle">Mazziere e ordine</div>
      <p class="stepSub">Metti i giocatori nell'ordine in cui siete seduti e tocca chi fa il mazziere. I punti restano a ognuno.</p>
      <div class="list">${rows}</div>
      <div class="sumBox">Mazziere: <b>${nameOf(t.dealer)}</b><br><span class="tiny">Dichiara per primo: ${nameOf(first)}. A ogni round il mazziere passa al giocatore dopo, in questo ordine.</span></div>
      <div class="actions"><button class="primary" data-act="tableSave">Conferma</button><button class="secondary" data-act="tableCancel">Annulla</button></div></div>`;
  }

  function finishedCard(v, g) {
    return `<div class="card"><h2>Partita completata 🎉</h2><p class="note">Tutti i round sono stati giocati. La classifica è nella scheda Classifica.</p>
      ${v.isHost ? '<div class="actions"><button class="secondary" data-act="resetGame">Nuova partita (stessi giocatori)</button></div>' : ''}</div>`;
  }

  function standingsTab(v, g) {
    const st = Core.standings(g);
    const rows = st.map((p) => {
      const m = v.members.find((x) => x.id === p.id);
      const lastH = g.history[g.history.length - 1];
      const last = lastH ? lastH.changes.find((c) => c.playerId === p.id) : null;
      const dot = m ? (m.hasPhone ? `<span class="dot ${m.connected ? 'on' : 'off'}"></span>` : '<span class="dot"></span>') : '';
      return `<div class="item ${canAct(p.id) && !v.isHost ? 'me' : mineOf(v).includes(p.id) ? 'me' : ''}"><div><div class="name">${dot}${p.rank}. ${esc(p.name)}</div>
        <div class="stats"><span class="deltaPos">${p.wins} vittorie</span><span class="deltaNeg">${p.losses} perdite</span></div></div>
        <div class="scoreBox">${last ? `<div class="lastDelta ${last.delta > 0 ? 'deltaPos' : last.delta < 0 ? 'deltaNeg' : 'deltaZero'}">${last.delta > 0 ? '+' : ''}${last.delta} ultimo round</div>` : ''}<div class="score">${p.score} <span class="tiny muted">punti</span></div></div></div>`;
    }).join('');
    const done = g.roundIndex; // round finiti (compresi quelli da cui si e' ripresa la partita)
    const saveLabel = done ? `Salva (fino al round ${done} finito)` : 'Salva (nessun round ancora finito)';
    const manage = `<div class="card"><h2>Partita</h2>
      <p class="note">Il salvataggio contiene solo i round finiti: un round a metà non viene salvato.</p>
      <div class="actions"><button class="secondary" data-act="save">${saveLabel}</button>
      ${v.isHost
        ? `<button class="secondary ${app.armed === 'undoRound' ? 'armed' : ''}" data-act="undoRound" ${g.history.length ? '' : 'disabled'}>${app.armed === 'undoRound' ? 'Tocca ancora per annullare' : 'Annulla ultimo round'}</button>
           <button class="danger ${app.armed === 'close' ? 'armed' : ''}" data-act="close">${app.armed === 'close' ? 'Tocca ancora per chiudere' : 'Chiudi stanza'}</button>`
        : '<button class="secondary" data-act="leave">Esci</button>'}</div></div>`;
    return `<div class="card"><h2>Classifica</h2><div class="list">${rows}</div></div>${manage}`;
  }

  function historyTab(g) {
    const name = (id) => { const p = g.players.find((x) => x.id === id); return p ? esc(p.name) : '?'; };
    const base = g.base
      ? `<div class="sumBox"><b>Si riparte dal round ${g.base.rounds}</b><br><span class="tiny">${g.players.map((p) => `${esc(p.name)}: ${g.base.scores[p.id] ?? 0}`).join(' · ')}</span></div>` : '';
    if (!g.history.length) {
      return `<div class="card"><h2>Storico</h2>${base}<p class="note">Nessun round ancora finito.</p></div>`;
    }
    const rows = g.history.slice().reverse().map((h) =>
      `<tr><td>${h.round}</td><td>${h.handSize}</td><td>${h.mult === 2 ? 'x2' : h.pass === 1 ? 'A' : 'D'}</td>
       <td>${h.changes.map((c) => `<span class="${c.delta >= 0 ? 'deltaPos' : 'deltaNeg'}">${name(c.playerId)}: ${c.delta >= 0 ? '+' : ''}${c.delta}</span>${c.bet === null || c.bet === undefined ? '' : ` <span class="muted tiny">(${c.bet}→${c.taken})</span>`}`).join('<br>')}</td>
       <td>${h.changes.map((c) => `${name(c.playerId)}: ${c.score}`).join('<br>')}</td></tr>`).join('');
    return `<div class="card"><h2>Storico</h2>${base}<div style="overflow:auto"><table><thead><tr><th>#</th><th>Carte</th><th>Fase</th><th>Variazioni</th><th>Punteggi</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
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
    cards(d) { roomCmd({ t: 'lobby', op: 'cards', value: d.value === 'on' }); },
    playCard(d) { act({ type: 'playCard', player: d.player, card: d.card }); },
    debug() { app.debug = !app.debug; render(); },
    nextLink() { app.linkIdx = (app.linkIdx || 0) + 1; render(); },
    copyLink(d) {
      const done = () => toast('Link copiato.');
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(d.url).then(done, () => toast(d.url));
      else toast(d.url);
    },
    shareLink(d) {
      if (window.AndroidNearby && window.AndroidNearby.shareText) window.AndroidNearby.shareText(d.url);
      else handlers.copyLink(d);
    },
    joinRoom(d) { connectTo({ id: d.id, name: (app.hosts.find((h) => h.id === d.id) || {}).name || '' }); },
    leave() { leave(); },
    close() { confirmTap('close', leave); },
    tab(d) { app.tab = d.tab; render(); },

    claim(d) { app.client.claim(d.id); },
    up(d) { roomCmd({ t: 'lobby', op: 'move', id: d.id, dir: -1 }); },
    down(d) { roomCmd({ t: 'lobby', op: 'move', id: d.id, dir: 1 }); },
    remove(d) { roomCmd({ t: 'lobby', op: 'remove', id: d.id }); },
    dealer(d) { roomCmd({ t: 'lobby', op: 'dealer', id: d.id }); },
    removeLocal(d) { app.client.removeLocal(d.id); },
    addMember() {
      const name = (app.draft.newName || '').trim();
      if (!name) return toast('Scrivi il nome del giocatore.');
      app.draft.newName = '';
      app.client.addLocal(name); // un'altra persona che gioca da questo telefono
    },
    start() { roomCmd({ t: 'start' }); },
    async load() {
      const text = await Platform.openText();
      if (text === null) return;
      try {
        const data = Core.importText(text);
        roomCmd({ t: 'load', names: data.names, state: data.state, deck: data.deck });
      } catch (e) {
        toast('Impossibile caricare il file: il formato non è valido.');
      }
    },
    deck(d) { roomCmd({ t: 'lobby', op: 'deck', value: Number(d.value) }); },
    fromScoresOpen() { app.fromScores = true; render(); },
    fromScoresClose() { app.fromScores = false; render(); },
    fromScoresGo() {
      const last = String(app.draft.lastRound ?? '').trim();
      const scores = {};
      Object.entries(app.draft.scores || {}).forEach(([id, val]) => { scores[id] = String(val).trim(); });
      app.fromScores = false;
      app.draft.lastRound = '';
      app.draft.scores = {};
      roomCmd({ t: 'startFrom', lastRound: last === '' ? 0 : Number(last), scores });
      render();
    },

    startRound() { act({ type: 'startRound' }); },
    pickBet(d) { app.betFor = d.player; render(); },
    bet(d) { app.betFor = null; act({ type: 'bet', player: d.player, value: Number(d.value) }); },
    undoBet() { act({ type: 'undoBet' }); },
    endPlay() { act({ type: 'endPlay' }); },
    pickTaken(d) { app.takenFor = d.player; render(); },
    setTaken(d) { app.takenFor = null; act({ type: 'setTaken', player: d.player, value: Number(d.value) }); },
    apply() { app.takenFor = null; act({ type: 'applyRound' }); },
    undoRound() { confirmTap('undoRound', () => act({ type: 'undoRound' })); },
    resetGame() { confirmTap('resetGame', () => roomCmd({ t: 'reset' })); },

    // mazziere e ordine
    openTable() {
      const g = view().game;
      const d = Core.derive(g);
      app.table = { order: g.players.map((p) => p.id), dealer: g.players[d.dealer].id };
      render();
    },
    tableUp(d) { moveTable(d.id, -1); },
    tableDown(d) { moveTable(d.id, 1); },
    tableDealer(d) { app.table.dealer = d.id; render(); },
    tableCancel() { app.table = null; render(); },
    tableSave() {
      const g = view().game;
      const t = app.table;
      app.table = null;
      const same = t.order.every((id, i) => g.players[i].id === id);
      if (!same) act({ type: 'setOrder', order: t.order });
      act({ type: 'setDealer', player: t.dealer });
      render();
    },

    // Salva solo i round finiti (exportText non include mai il round in corso)
    save() {
      const g = view().game;
      const d = new Date();
      const stamp = d.toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
      Platform.saveText('presina-partita-' + stamp + '.txt', Core.exportText(g));
    },
  };

  function moveTable(id, dir) {
    const o = app.table.order;
    const i = o.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= o.length) return;
    [o[i], o[j]] = [o[j], o[i]];
    render();
  }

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
    const t = e.target;
    if (t.id === 'name') app.draft.name = t.value;
    if (t.id === 'newName') app.draft.newName = t.value;
    const k = t.dataset && t.dataset.draft;
    if (k) {
      if (k.startsWith('score:')) (app.draft.scores = app.draft.scores || {})[k.slice(6)] = t.value;
      else app.draft[k] = t.value;
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.id === 'newName') handlers.addMember();
  });

  // Tasto "indietro" di Android: dentro una stanza non chiude l'app per sbaglio.
  window.__onBack = () => {
    if (app.table) { app.table = null; render(); return true; }
    if (app.fromScores) { app.fromScores = false; render(); return true; }
    if (app.role) { toast('Usa il pulsante Esci per uscire dalla stanza.'); return true; }
    if (app.scanning || app.conn !== 'idle') { leave(); return true; }
    return false; // schermata iniziale: lascia che l'app vada in background
  };

  // Per i test: stato leggibile dall'esterno
  window.__presina = { app, handlers };

  render();
})();
