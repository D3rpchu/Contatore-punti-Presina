/*
 * Presina core: regole del gioco + stanza host/client.
 * Nessuna dipendenza e nessun codice di rete: gira in Node (test) e in un browser/WebView.
 *
 * Parte 1 - Motore: createGame / reduce / derive / standings / exportText / importText
 * Parte 2 - Room (lato host) e Client (lato telefono): scambiano solo messaggi JSON,
 *           il trasporto (Bluetooth, ecc.) deve solo consegnarli.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PresinaCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DECK_CARDS = 40;

  /* ------------------------------------------------------------------ */
  /* Parte 1 - Motore (stesse regole dell'html a un telefono)           */
  /* ------------------------------------------------------------------ */

  // Carte a testa per ogni round: 1..max, poi max-1..1, poi un ultimo giro da 1 carta a punti doppi.
  // pass: 1 = fase "ascendente", 2 = "discendente" (nello storico: A / D).
  function buildRounds(max) {
    const seq = [];
    for (let i = 1; i <= max; i++) seq.push(i);
    if (max === 1) seq.push(1);
    else for (let i = max - 1; i >= 1; i--) seq.push(i);
    seq.push(1);
    return seq.map((handSize, i) => ({
      handSize,
      multiplier: i === seq.length - 1 ? 2 : 1,
      pass: i < max ? 1 : 2,
    }));
  }

  function roundsFor(n, deck = DECK_CARDS) {
    return buildRounds(Math.floor(deck / n));
  }

  // Indovini: 10 + 2*puntata. Sbagli: -2 per ogni mano di scarto. Ultimo round x2.
  function scoreFor(bet, taken, multiplier) {
    const raw = bet === taken ? 10 + 2 * bet : -2 * Math.abs(bet - taken);
    return raw * multiplier;
  }

  const sum = (arr) => arr.reduce((s, x) => s + (x === null ? 0 : x), 0);
  const clone = (x) => JSON.parse(JSON.stringify(x));

  // players: array di nomi oppure di {id, name}, nell'ordine di gioco.
  function createGame(players, { deck = DECK_CARDS } = {}) {
    const n = players.length;
    if (!Number.isInteger(n) || n < 2 || n > deck) {
      throw new Error(`Servono da 2 a ${deck} giocatori.`);
    }
    return {
      version: 0,
      deck,
      rounds: roundsFor(n, deck),
      roundIndex: 0,
      // dealer -> betting -> play -> taken -> review -> (dealer ... | finished)
      phase: 'dealer',
      betTurn: 0, // posizione nell'ordine di dichiarazione
      players: players.map((p, i) => {
        const obj = typeof p === 'string' ? { name: p } : p;
        return {
          id: obj.id || 'p' + i,
          name: String(obj.name || '').trim() || `Giocatore ${i + 1}`,
          score: 0,
          wins: 0,
          losses: 0,
        };
      }),
      bets: Array(n).fill(null), // puntate (indice = giocatore)
      taken: Array(n).fill(null), // mani prese davvero
      history: [],
    };
  }

  // Valori calcolati utili alla schermata (non fanno parte dello stato).
  function derive(s) {
    const n = s.players.length;
    const rd = s.rounds[s.roundIndex];
    if (!rd) return { finished: true };
    const start = s.roundIndex % n; // chi dichiara per primo
    const order = Array.from({ length: n }, (_, k) => (start + k) % n);
    const sumBets = sum(s.bets);
    let forbiddenBet = null; // valore vietato all'ultimo che dichiara
    if (s.phase === 'betting' && s.betTurn === n - 1) {
      const f = rd.handSize - sumBets;
      if (f >= 0 && f <= rd.handSize) forbiddenBet = f;
    }
    return {
      finished: false,
      handSize: rd.handSize,
      multiplier: rd.multiplier,
      order,
      dealer: order[n - 1], // il mazziere dichiara per ultimo
      currentBettor: s.phase === 'betting' ? order[s.betTurn] : null,
      sumBets,
      sumTaken: sum(s.taken),
      balance: sumBets - rd.handSize, // il numero grande della schermata "Giocate"
      forbiddenBet,
    };
  }

  function standings(s) {
    const ordered = s.players
      .map((p, i) => ({ ...p, order: i }))
      .sort((a, b) => b.score - a.score || a.order - b.order);
    let rank = 0;
    let prev = null;
    return ordered.map((p, i) => {
      if (i === 0) rank = 1;
      else if (p.score !== prev) rank++;
      prev = p.score;
      return { ...p, rank };
    });
  }

  /*
   * reduce(state, action, actor) -> { ok:true, state } | { ok:false, error }
   * actor: 'host' (puo' fare tutto) oppure l'id di un giocatore (puo' agire solo per se').
   * Lo stato in ingresso non viene modificato.
   */
  function reduce(prev, action, actor) {
    const fail = (error) => ({ ok: false, error });
    const isHost = actor === 'host';
    if (!action || typeof action.type !== 'string') return fail('azione-non-valida');
    if (prev.phase === 'finished' && action.type !== 'undoRound') return fail('partita-finita');

    const s = clone(prev);
    const n = s.players.length;
    const d = derive(s);
    const idxOf = (id) => s.players.findIndex((p) => p.id === id);
    const mayAct = (idx) => isHost || (idx >= 0 && s.players[idx].id === actor);
    const validValue = (v) => Number.isInteger(v) && v >= 0 && v <= d.handSize;
    const done = () => {
      s.version++;
      return { ok: true, state: s };
    };

    switch (action.type) {
      case 'startRound': {
        if (s.phase !== 'dealer') return fail('fase-sbagliata');
        if (!mayAct(d.dealer)) return fail('non-consentito');
        s.phase = 'betting';
        s.betTurn = 0;
        return done();
      }

      case 'bet': {
        if (s.phase !== 'betting') return fail('fase-sbagliata');
        const idx = idxOf(action.player);
        if (idx < 0) return fail('giocatore-sconosciuto');
        if (idx !== d.currentBettor) return fail('non-e-il-tuo-turno');
        if (!mayAct(idx)) return fail('non-consentito');
        if (!validValue(action.value)) return fail('valore-non-valido');
        if (action.value === d.forbiddenBet) return fail('valore-vietato');
        s.bets[idx] = action.value;
        s.betTurn++;
        if (s.betTurn === n) s.phase = 'play';
        return done();
      }

      // "Indietro" durante le dichiarazioni (anche dalla schermata "Giocate")
      case 'undoBet': {
        if (s.phase !== 'betting' && s.phase !== 'play') return fail('fase-sbagliata');
        if (s.phase === 'betting' && s.betTurn === 0) return fail('niente-da-annullare');
        const turn = s.phase === 'play' ? n - 1 : s.betTurn - 1;
        const idx = d.order[turn];
        if (!mayAct(idx)) return fail('non-consentito');
        s.bets[idx] = null;
        s.betTurn = turn;
        s.phase = 'betting';
        return done();
      }

      case 'endPlay': {
        if (s.phase !== 'play') return fail('fase-sbagliata');
        if (!isHost) return fail('solo-host');
        s.phase = 'taken';
        return done();
      }

      // Mani prese: ognuno inserisce le sue, in qualsiasi ordine e modificabili.
      case 'setTaken': {
        if (s.phase !== 'taken' && s.phase !== 'review') return fail('fase-sbagliata');
        const idx = idxOf(action.player);
        if (idx < 0) return fail('giocatore-sconosciuto');
        if (!mayAct(idx)) return fail('non-consentito');
        if (!validValue(action.value)) return fail('valore-non-valido');
        s.taken[idx] = action.value;
        const all = s.taken.every((x) => x !== null);
        s.phase = all && sum(s.taken) === d.handSize ? 'review' : 'taken';
        return done();
      }

      case 'applyRound': {
        if (s.phase !== 'review') return fail('fase-sbagliata');
        if (!isHost) return fail('solo-host');
        const changes = s.players.map((p, i) => {
          const delta = scoreFor(s.bets[i], s.taken[i], d.multiplier);
          p.score += delta;
          if (delta > 0) p.wins++;
          else if (delta < 0) p.losses++;
          return { playerId: p.id, bet: s.bets[i], taken: s.taken[i], delta, score: p.score };
        });
        const rd = s.rounds[s.roundIndex];
        s.history.push({ round: s.roundIndex + 1, handSize: rd.handSize, pass: rd.pass, mult: rd.multiplier, changes });
        s.roundIndex++;
        s.bets = Array(n).fill(null);
        s.taken = Array(n).fill(null);
        s.betTurn = 0;
        s.phase = s.roundIndex >= s.rounds.length ? 'finished' : 'dealer';
        return done();
      }

      // "Annulla ultimo round": toglie l'ultimo round applicato e riparte dal mazziere.
      case 'undoRound': {
        if (!isHost) return fail('solo-host');
        if (!s.history.length) return fail('niente-da-annullare');
        const h = s.history.pop();
        s.players.forEach((p, i) => {
          const c = h.changes[i];
          p.score -= c.delta;
          if (c.delta > 0) p.wins--;
          else if (c.delta < 0) p.losses--;
        });
        s.roundIndex = h.round - 1;
        s.bets = Array(n).fill(null);
        s.taken = Array(n).fill(null);
        s.betTurn = 0;
        s.phase = 'dealer';
        return done();
      }

      default:
        return fail('azione-sconosciuta');
    }
  }

  // Stesso formato .txt dell'html a un telefono: "n, round, nomi..." poi una riga di variazioni per round.
  function exportText(s) {
    const round = s.roundIndex + 1;
    const names = s.players.map((p) => p.name.replace(/,/g, ' '));
    const rows = s.history.map((h) => h.changes.map((c) => c.delta).join(', '));
    return [`${names.length}, ${round}, ${names.join(', ')}`, ...rows].join('\n') + '\n';
  }

  // Ritorna { names, round, state }. Con round 0 e' solo una lista giocatori (state = null).
  function importText(text, { deck = DECK_CARDS } = {}) {
    const lines = text.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    if (!lines.length) throw new Error('File vuoto');
    const head = lines[0].split(',').map((x) => x.trim());
    const n = Number(head[0]);
    const round = Number(head[1]);
    if (!Number.isInteger(n) || n < 2 || n > deck || !Number.isInteger(round) || round < 0) {
      throw new Error('Intestazione non valida');
    }
    const names = head.slice(2);
    if (names.length !== n) throw new Error('Numero giocatori non valido');
    const rows = lines.slice(1).map((line) =>
      line.split(',').map((x) => {
        const v = Number(x.trim());
        if (!Number.isFinite(v)) throw new Error('Punteggio non valido');
        return v;
      })
    );
    if (rows.some((r) => r.length !== n)) throw new Error('Numero punteggi non valido');
    if (rows.length !== Math.max(0, round - 1)) throw new Error('Numero round non valido');
    const rounds = roundsFor(n, deck);
    if (round > rounds.length + 1) throw new Error('Round oltre la fine della partita');
    if (round === 0) return { names, round, state: null };

    const s = createGame(names, { deck });
    rows.forEach((row, j) => {
      const rd = rounds[j];
      const changes = s.players.map((p, i) => {
        p.score += row[i];
        if (row[i] > 0) p.wins++;
        else if (row[i] < 0) p.losses++;
        return { playerId: p.id, bet: null, taken: null, delta: row[i], score: p.score };
      });
      s.history.push({ round: j + 1, handSize: rd.handSize, pass: rd.pass, mult: rd.multiplier, changes });
    });
    s.roundIndex = round - 1;
    s.phase = s.roundIndex >= rounds.length ? 'finished' : 'dealer';
    return { names, round, state: s };
  }

  /* ------------------------------------------------------------------ */
  /* Parte 2 - Stanza (host) e Client (ogni telefono)                   */
  /* ------------------------------------------------------------------ */

  /*
   * Room vive SOLO sul telefono host ed e' l'unica copia "ufficiale" dei punteggi.
   *
   * send(peerId, msg): consegna un messaggio JSON a un telefono. Il peerId lo decide il trasporto
   * (per il Bluetooth sara' l'id della connessione). Il telefono dell'host stesso e' il peer 'local'.
   *
   * Messaggi in ingresso (handleMessage):
   *   {t:'join', clientId, name}      entra nella stanza (clientId = id casuale salvato sul telefono,
   *                                   serve a riprendere il proprio posto dopo una riconnessione)
   *   {t:'claim', memberId}           prende un posto libero (es. giocatore aggiunto dall'host)
   *   {t:'act', action}               azione di gioco (vedi reduce)
   *   solo da 'local' (host):
   *   {t:'lobby', op:'add'|'remove'|'move'|'rename', ...}, {t:'start'}, {t:'reset'}
   * Messaggi in uscita: {t:'sync', members, game, you, isHost} e {t:'err', error}
   */
  class Room {
    constructor({ send }) {
      this.send = send;
      this.members = []; // { id, name, clientId|null, peerId|null }
      this.game = null;
      this.peers = new Map(); // peerId -> clientId
      this.nextId = 1;
    }

    isHost(peerId) {
      return peerId === 'local';
    }

    memberOfPeer(peerId) {
      const clientId = this.peers.get(peerId);
      return clientId ? this.members.find((m) => m.clientId === clientId) || null : null;
    }

    publicMembers() {
      return this.members.map((m) => ({
        id: m.id,
        name: m.name,
        hasPhone: m.clientId !== null,
        connected: m.peerId !== null,
      }));
    }

    syncAll() {
      const members = this.publicMembers();
      for (const peerId of this.peers.keys()) {
        const me = this.memberOfPeer(peerId);
        this.send(peerId, {
          t: 'sync',
          members,
          game: this.game,
          you: me ? me.id : null,
          isHost: this.isHost(peerId),
        });
      }
    }

    peerLeft(peerId) {
      const m = this.memberOfPeer(peerId);
      if (m) m.peerId = null;
      this.peers.delete(peerId);
      this.syncAll();
    }

    handleMessage(peerId, msg) {
      const err = (error) => this.send(peerId, { t: 'err', error });
      if (!msg || typeof msg.t !== 'string') return err('messaggio-non-valido');

      switch (msg.t) {
        case 'join': {
          if (!msg.clientId) return err('clientId-mancante');
          this.peers.set(peerId, msg.clientId);
          let m = this.members.find((x) => x.clientId === msg.clientId);
          if (m) {
            m.peerId = peerId; // riconnessione: riprende il suo posto
          } else if (!this.game) {
            this.members.push({
              id: 'm' + this.nextId++,
              name: String(msg.name || '').trim() || 'Giocatore',
              clientId: msg.clientId,
              peerId,
            });
          } // partita gia' iniziata e posto sconosciuto: resta spettatore finche' non fa 'claim'
          return this.syncAll();
        }

        case 'claim': {
          const clientId = this.peers.get(peerId);
          if (!clientId) return err('devi-prima-fare-join');
          if (this.memberOfPeer(peerId)) return err('hai-gia-un-posto');
          const m = this.members.find((x) => x.id === msg.memberId);
          if (!m) return err('posto-sconosciuto');
          if (m.clientId !== null && m.peerId !== null) return err('posto-occupato');
          m.clientId = clientId;
          m.peerId = peerId;
          return this.syncAll();
        }

        case 'act': {
          if (!this.game) return err('partita-non-iniziata');
          const me = this.memberOfPeer(peerId);
          const actor = this.isHost(peerId) ? 'host' : me && me.id;
          if (!actor) return err('non-hai-un-posto');
          const r = reduce(this.game, msg.action, actor);
          if (!r.ok) return err(r.error);
          this.game = r.state;
          return this.syncAll();
        }

        case 'lobby':
        case 'start':
        case 'load':
        case 'reset': {
          if (!this.isHost(peerId)) return err('solo-host');
          return this.hostCommand(peerId, msg, err);
        }

        default:
          return err('messaggio-sconosciuto');
      }
    }

    hostCommand(peerId, msg, err) {
      if (msg.t === 'reset') {
        this.game = null; // si torna alla lobby, i posti restano
        return this.syncAll();
      }
      // Carica una partita salvata (msg.names, msg.state da importText). I posti si abbinano per nome
      // ai telefoni gia' collegati; gli altri diventano posti liberi che si prendono con 'claim'.
      if (msg.t === 'load') {
        if (this.game) return err('partita-gia-iniziata');
        if (!Array.isArray(msg.names) || msg.names.length < 2) return err('file-non-valido');
        const state = msg.state ? clone(msg.state) : null;
        if (state && (!Array.isArray(state.players) || state.players.length !== msg.names.length)) {
          return err('file-non-valido');
        }
        const used = new Set();
        const key = (s) => String(s).trim().toLowerCase();
        this.members = msg.names.map((name) => {
          const k = this.members.findIndex((m, j) => !used.has(j) && key(m.name) === key(name));
          if (k >= 0) {
            used.add(k);
            this.members[k].name = String(name).trim(); // vale il nome scritto nel file salvato
            return this.members[k];
          }
          return { id: 'm' + this.nextId++, name: String(name).trim() || 'Giocatore', clientId: null, peerId: null };
        });
        if (state) {
          state.players.forEach((p, i) => (p.id = this.members[i].id));
          state.history.forEach((h) => h.changes.forEach((c, i) => (c.playerId = this.members[i].id)));
          this.game = state;
        }
        return this.syncAll();
      }
      if (msg.t === 'start') {
        if (this.game) return err('partita-gia-iniziata');
        if (this.members.length < 2) return err('servono-almeno-2-giocatori');
        this.game = createGame(this.members.map((m) => ({ id: m.id, name: m.name })));
        return this.syncAll();
      }
      // lobby: possibile solo prima dell'inizio
      if (this.game) return err('partita-gia-iniziata');
      const i = this.members.findIndex((m) => m.id === msg.id);
      switch (msg.op) {
        case 'add': // giocatore senza telefono, lo gestisce l'host (o qualcuno con 'claim')
          this.members.push({
            id: 'm' + this.nextId++,
            name: String(msg.name || '').trim() || 'Giocatore',
            clientId: null,
            peerId: null,
          });
          break;
        case 'remove':
          if (i < 0) return err('posto-sconosciuto');
          this.members.splice(i, 1);
          break;
        case 'move': {
          const j = i + (msg.dir < 0 ? -1 : 1);
          if (i < 0 || j < 0 || j >= this.members.length) return err('spostamento-non-valido');
          [this.members[i], this.members[j]] = [this.members[j], this.members[i]];
          break;
        }
        case 'rename':
          if (i < 0) return err('posto-sconosciuto');
          this.members[i].name = String(msg.name || '').trim() || this.members[i].name;
          break;
        default:
          return err('operazione-sconosciuta');
      }
      return this.syncAll();
    }
  }

  /* Client: ogni telefono (anche l'host, che parla con la sua Room come peer 'local'). */
  class Client {
    constructor({ send, clientId, name }) {
      this.send = send; // send(msg) verso l'host
      this.clientId = clientId;
      this.name = name;
      this.view = null; // ultimo {t:'sync'} ricevuto
      this.lastError = null;
      this.onChange = null;
    }
    join() {
      this.send({ t: 'join', clientId: this.clientId, name: this.name });
    }
    claim(memberId) {
      this.send({ t: 'claim', memberId });
    }
    act(action) {
      this.send({ t: 'act', action });
    }
    handle(msg) {
      if (msg.t === 'sync') {
        this.view = msg;
        this.lastError = null;
      } else if (msg.t === 'err') {
        this.lastError = msg.error;
      }
      if (this.onChange) this.onChange(this);
    }
  }

  return {
    DECK_CARDS,
    buildRounds,
    roundsFor,
    scoreFor,
    createGame,
    derive,
    standings,
    reduce,
    exportText,
    importText,
    Room,
    Client,
  };
});
