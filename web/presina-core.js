/*
 * Presina core: regole del gioco + stanza host/client.
 * Nessuna dipendenza e nessun codice di rete: gira in Node (test) e in un browser/WebView.
 *
 * Parte 1 - Motore: createGame / createGameFromTotals / reduce / derive / standings / exportText / importText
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
  const mod = (a, n) => ((a % n) + n) % n;

  /* ---- Carte (modalita' "gioca nell'app"): mazzo da briscola da 40 ---- */
  const SUITS = ['d', 'c', 's', 'b']; // denari, coppe, spade, bastoni
  // dal piu' debole al piu' forte (ordine della briscola): 2 4 5 6 7 Fante Cavallo Re Tre Asso
  const RANKS = ['2', '4', '5', '6', '7', 'F', 'Q', 'R', '3', 'A'];
  const FULL_DECK = SUITS.flatMap((su) => RANKS.map((r) => su + r)); // es. 'dA' = asso di denari
  const suitOf = (card) => card[0];
  const strength = (card) => RANKS.indexOf(card.slice(1));

  function makeRng(seed) {
    let h = 1779033703;
    const str = String(seed);
    for (let i = 0; i < str.length; i++) {
      h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    let a = h >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffle(arr, rnd) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  const emptyCards = () => ({ on: true, hands: {}, rest: [], trumpCard: null, trumpSuit: null, trick: [], lastTrick: null, leader: 0, trickNo: 0 });

  // Carte che si possono giocare: se c'e' un seme di mano e ne hai, devi rispondere a quel seme.
  function legalCards(trick, hand) {
    if (!trick || !trick.length) return hand.slice();
    const lead = suitOf(trick[0].card);
    const same = hand.filter((c) => suitOf(c) === lead);
    return same.length ? same : hand.slice();
  }

  // Vince la carta piu' alta della briscola se ne e' stata giocata almeno una; altrimenti la piu' alta del seme di mano.
  // Se non c'e' una briscola (mazzo finito), il seme della prima carta di ogni mano fa da briscola.
  function trickWinner(trick, trumpSuit) {
    const lead = suitOf(trick[0].card);
    const win = trumpSuit && trick.some((t) => suitOf(t.card) === trumpSuit) ? trumpSuit : lead;
    let best = null;
    for (const t of trick) if (suitOf(t.card) === win && (!best || strength(t.card) > strength(best.card))) best = t;
    return best.player;
  }

  // Cio' che puo' vedere un telefono: le mani degli altri e il mazzo rimasto restano segreti.
  function redactGame(game, seatIds) {
    if (!game || !game.cards || !game.cards.on) return game;
    const g = clone(game);
    const c = g.cards;
    c.handCounts = Object.fromEntries(Object.entries(game.cards.hands).map(([k, v]) => [k, v.length]));
    const mine = {};
    // Ultimo round (una carta a testa, punti doppi): si gioca "alla cieca", si vedono le carte degli altri e non la propria.
    const blind = game.roundIndex === game.rounds.length - 1;
    if (blind) {
      for (const [id, h] of Object.entries(c.hands)) if (!(seatIds || []).includes(id)) mine[id] = h;
      c.blind = true;
    } else {
      for (const id of seatIds || []) if (c.hands[id]) mine[id] = c.hands[id];
    }
    c.hands = mine;
    delete c.rest;
    return g;
  }

  // Chi dichiara per primo nel round corrente: di base ruota di uno a ogni round;
  // `shift` serve a scegliere il mazziere a mano (es. dopo aver caricato una partita).
  function startIndex(s) {
    return mod(s.roundIndex + (s.shift || 0), s.players.length);
  }

  // shift da usare perche' al round `roundIndex` il mazziere sia il giocatore `dealerIdx`
  // (il mazziere dichiara per ultimo, cioe' e' quello prima di chi inizia).
  function shiftFor(roundIndex, dealerIdx, n) {
    return mod(dealerIdx + 1 - roundIndex, n);
  }

  // players: array di nomi oppure di {id, name}, nell'ordine di gioco.
  function createGame(players, { deck = DECK_CARDS, cards = false } = {}) {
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
      shift: 0, // vedi startIndex
      base: null, // se la partita e' ripresa da punteggi gia' fatti: { rounds, scores:{idGiocatore: punti} }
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
      cards: cards ? emptyCards() : null, // modalita' carte: mani, briscola, presa in corso
    };
  }

  /*
   * Partita ripresa "da fuori": si sa solo l'ultimo round giocato (0 = nessuno) e il totale di ogni giocatore.
   * players: [{id?, name, score}] nell'ordine di gioco. Lo storico parte da qui.
   */
  function createGameFromTotals(players, lastRound, { deck = DECK_CARDS, cards = false } = {}) {
    const g = createGame(players, { deck, cards });
    if (!Number.isInteger(lastRound) || lastRound < 0 || lastRound > g.rounds.length) throw new Error('round-non-valido');
    g.players.forEach((p, i) => {
      const sc = typeof players[i] === 'string' ? 0 : players[i].score === undefined ? 0 : players[i].score;
      if (!Number.isInteger(sc)) throw new Error('punteggio-non-valido');
      p.score = sc;
    });
    g.roundIndex = lastRound;
    g.phase = lastRound >= g.rounds.length ? 'finished' : 'dealer';
    if (lastRound > 0 || g.players.some((p) => p.score !== 0)) {
      g.base = { rounds: lastRound, scores: Object.fromEntries(g.players.map((p) => [p.id, p.score])) };
    }
    return g;
  }

  // Valori calcolati utili alla schermata (non fanno parte dello stato).
  function derive(s) {
    const n = s.players.length;
    const rd = s.rounds[s.roundIndex];
    if (!rd) return { finished: true };
    const start = startIndex(s); // chi dichiara per primo
    const order = Array.from({ length: n }, (_, k) => (start + k) % n);
    const dealer = order[n - 1]; // il mazziere dichiara per ultimo
    const sumBets = sum(s.bets);
    // Chi non ha ancora scelto (il mazziere escluso: sceglie per ultimo, quando tutti gli altri hanno scelto)
    const pending = order.filter((i) => i !== dealer && s.bets[i] === null);
    const dealerReady = pending.length === 0;
    let forbiddenBet = null; // valore vietato al mazziere
    if (s.phase === 'betting' && dealerReady && s.bets[dealer] === null) {
      const f = rd.handSize - sumBets;
      if (f >= 0 && f <= rd.handSize) forbiddenBet = f;
    }
    return {
      finished: false,
      handSize: rd.handSize,
      multiplier: rd.multiplier,
      order,
      dealer,
      pending, // indici dei giocatori (non mazziere) che devono ancora puntare
      dealerReady,
      sumBets,
      sumTaken: sum(s.taken),
      balance: sumBets - rd.handSize, // il numero grande della schermata "Giocate"
      forbiddenBet,
      // modalita' carte: di chi e' il turno di giocare una carta
      turn: s.cards && s.cards.on && s.phase === 'play' ? (s.cards.leader + s.cards.trick.length) % n : null,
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
   * actor: 'host' (puo' fare tutto), l'id di un giocatore oppure un elenco di id (un telefono con piu'
   * giocatori): ognuno puo' agire solo per i propri. Lo stato in ingresso non viene modificato.
   *
   * Azioni: startRound, bet{player,value}, undoBet, endPlay, setTaken{player,value}, applyRound,
   *         undoRound, setDealer{player}, setOrder{order:[id...]}
   */
  function reduce(prev, action, actor, seatsArg) {
    const fail = (error) => ({ ok: false, error });
    const isHost = actor === 'host';
    const mine = Array.isArray(actor) ? actor : [actor];
    if (!action || typeof action.type !== 'string') return fail('azione-non-valida');
    if (prev.phase === 'finished' && action.type !== 'undoRound') return fail('partita-finita');

    const s = clone(prev);
    const n = s.players.length;
    const d = derive(s);
    const idxOf = (id) => s.players.findIndex((p) => p.id === id);
    const cardsOn = !!(s.cards && s.cards.on);
    // Con le carte ognuno agisce solo per i posti del proprio telefono (anche l'host): le mani sono personali.
    const strict = cardsOn && Array.isArray(seatsArg);
    const mayAct = (idx) => (strict ? idx >= 0 && seatsArg.includes(s.players[idx].id) : isHost || (idx >= 0 && mine.includes(s.players[idx].id)));
    const mayLead = (idx) => isHost || mayAct(idx); // mazziere (o host) per far avanzare il round
    const validValue = (v) => Number.isInteger(v) && v >= 0 && v <= d.handSize;
    const done = () => {
      s.version++;
      return { ok: true, state: s };
    };

    switch (action.type) {
      case 'startRound': {
        if (s.phase !== 'dealer') return fail('fase-sbagliata');
        if (!mayLead(d.dealer)) return fail('non-consentito');
        if (cardsOn) {
          // si mescola tutto il mazzo e si distribuisce: tante carte a testa quante dice il round
          const rnd = makeRng(action.seed !== undefined ? action.seed : 'v' + s.version + ':' + s.roundIndex);
          const deck = shuffle(FULL_DECK.slice(), rnd);
          const hs = d.handSize;
          const hands = {};
          s.players.forEach((p, i) => { hands[p.id] = deck.slice(i * hs, (i + 1) * hs); });
          const rest = deck.slice(n * hs);
          const trumpCard = rest.length ? rest[0] : null; // la briscola e' scelta tra le carte rimaste
          s.cards = { on: true, hands, rest, trumpCard, trumpSuit: trumpCard ? suitOf(trumpCard) : null, trick: [], lastTrick: null, leader: d.order[0], trickNo: 0 };
        }
        s.phase = 'betting';
        return done();
      }

      // Puntate: ognuno sceglie la sua quando vuole, in qualsiasi ordine, e puo' cambiarla finche' il round non
      // avanza. Il mazziere sceglie per ultimo (e non puo' far tornare la somma al numero di carte).
      // Si passa a "Giocate" solo quando hanno scelto tutti.
      case 'bet': {
        if (s.phase !== 'betting') return fail('fase-sbagliata');
        const idx = idxOf(action.player);
        if (idx < 0) return fail('giocatore-sconosciuto');
        if (!mayAct(idx)) return fail('non-consentito');
        if (!validValue(action.value)) return fail('valore-non-valido');
        if (idx === d.dealer) {
          if (!d.dealerReady) return fail('aspetta-gli-altri');
          if (action.value === d.forbiddenBet) return fail('valore-vietato');
        }
        s.bets[idx] = action.value;
        if (s.bets.every((x) => x !== null)) {
          s.phase = 'play';
          if (cardsOn) s.taken = Array(n).fill(0); // le prese si contano da sole
        }
        return done();
      }

      // "Indietro" dalla schermata "Giocate": toglie la puntata del mazziere, gli altri possono ripensarci.
      // Puo' farlo l'host o chiunque sia seduto al tavolo (se qualcuno ha sbagliato numero, non deve cercare il mazziere).
      case 'undoBet': {
        if (s.phase !== 'play') return fail('fase-sbagliata');
        if (!isHost && !mine.some((id) => idxOf(id) >= 0)) return fail('non-consentito');
        if (cardsOn) {
          if (s.cards.trick.length || s.cards.trickNo) return fail('gia-iniziato');
          s.taken = Array(n).fill(null);
        }
        s.bets[d.dealer] = null;
        s.phase = 'betting';
        return done();
      }

      // Gioca una carta (solo modalita' carte): a turno, rispondendo al seme di mano se si puo'.
      // Quando tutti hanno giocato, la presa va a chi vince e questo gioca per primo nella presa dopo.
      case 'playCard': {
        if (!cardsOn) return fail('azione-sconosciuta');
        if (s.phase !== 'play') return fail('fase-sbagliata');
        const idx = idxOf(action.player);
        if (idx < 0) return fail('giocatore-sconosciuto');
        if (!mayAct(idx)) return fail('non-consentito');
        const c = s.cards;
        if (idx !== (c.leader + c.trick.length) % n) return fail('non-e-il-tuo-turno');
        const hand = c.hands[action.player] || [];
        // con una sola carta in mano non serve dire quale (nell'ultimo round non la si vede)
        const card = action.card === undefined && hand.length === 1 ? hand[0] : action.card;
        if (!hand.includes(card)) return fail('carta-non-in-mano');
        if (!legalCards(c.trick, hand).includes(card)) return fail('devi-rispondere-al-seme');
        c.hands[action.player] = hand.filter((x) => x !== card);
        c.trick.push({ player: action.player, card });
        if (c.trick.length === n) {
          const winner = trickWinner(c.trick, c.trumpSuit);
          s.taken[idxOf(winner)]++;
          c.lastTrick = { cards: c.trick, winner };
          c.trick = [];
          c.trickNo++;
          c.leader = idxOf(winner);
          if (c.trickNo >= d.handSize) s.phase = 'review';
        }
        return done();
      }

      case 'endPlay': {
        if (s.phase !== 'play') return fail('fase-sbagliata');
        if (cardsOn) return fail('automatico'); // con le carte il round finisce quando sono state giocate tutte
        if (!mayLead(d.dealer)) return fail('non-consentito'); // il mazziere (o host) chiude le giocate
        s.phase = 'taken';
        return done();
      }

      // Mani prese: ognuno inserisce le sue, in qualsiasi ordine e modificabili.
      case 'setTaken': {
        if (cardsOn) return fail('automatico');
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
        if (!mayLead(d.dealer)) return fail('non-consentito'); // il mazziere (o host) applica i punteggi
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
        if (cardsOn) s.cards = emptyCards();
        s.phase = s.roundIndex >= s.rounds.length ? 'finished' : 'dealer';
        return done();
      }

      // "Annulla ultimo round": toglie l'ultimo round applicato e riparte dal mazziere.
      // Non si puo' tornare prima del punto da cui la partita e' stata ripresa.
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
        if (cardsOn) s.cards = emptyCards();
        s.phase = 'dealer';
        return done();
      }

      // Scelta del mazziere a mano (solo tra un round e l'altro). Poi la rotazione riparte da lui.
      case 'setDealer': {
        if (!isHost) return fail('solo-host');
        if (s.phase !== 'dealer') return fail('fase-sbagliata');
        const idx = idxOf(action.player);
        if (idx < 0) return fail('giocatore-sconosciuto');
        s.shift = shiftFor(s.roundIndex, idx, n);
        return done();
      }

      // Nuovo ordine dei giocatori (solo tra un round e l'altro). I punti restano agli stessi giocatori;
      // il mazziere resta lo stesso giocatore (si puo' cambiare con setDealer).
      case 'setOrder': {
        if (!isHost) return fail('solo-host');
        if (s.phase !== 'dealer') return fail('fase-sbagliata');
        const ids = action.order;
        if (!Array.isArray(ids) || ids.length !== n || new Set(ids).size !== n || ids.some((id) => idxOf(id) < 0)) {
          return fail('ordine-non-valido');
        }
        const dealerId = s.players[d.dealer].id;
        const byId = Object.fromEntries(s.players.map((p) => [p.id, p]));
        s.players = ids.map((id) => byId[id]);
        s.history.forEach((h) => {
          const byPlayer = Object.fromEntries(h.changes.map((c) => [c.playerId, c]));
          h.changes = ids.map((id) => byPlayer[id]);
        });
        s.shift = shiftFor(s.roundIndex, idxOf(dealerId), n);
        return done();
      }

      default:
        return fail('azione-sconosciuta');
    }
  }

  /*
   * Salvataggio .txt (stesso formato dell'html a un telefono): "n, round, nomi..." poi una riga di variazioni
   * per ogni round FINITO. Il round in corso non e' mai incluso: si riparte sempre dall'ultimo round finito.
   * Se la partita era stata ripresa da punteggi gia' fatti, c'e' in piu' una riga "@base, rounds, punti..."
   * con il punto di partenza (i file vecchi, senza questa riga, si leggono come prima).
   */
  function exportText(s) {
    const round = s.roundIndex + 1;
    const names = s.players.map((p) => p.name.replace(/,/g, ' '));
    const lines = [`${names.length}, ${round}, ${names.join(', ')}`];
    if (s.deck !== DECK_CARDS) lines.push(`@deck, ${s.deck}`); // mazzo ridotto (prove)
    if (s.base) lines.push(['@base', s.base.rounds, ...s.players.map((p) => s.base.scores[p.id])].join(', '));
    s.history.forEach((h) => lines.push(h.changes.map((c) => c.delta).join(', ')));
    return lines.join('\n') + '\n';
  }

  // Ritorna { names, round, state }. Con round 0 e' solo una lista giocatori (state = null).
  function importText(text, opts = {}) {
    let deck = opts.deck || DECK_CARDS;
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

    let base = null;
    let from = 1;
    // righe opzionali dopo l'intestazione (i file vecchi non le hanno): @deck, carte  /  @base, round, punti...
    while (lines[from] && lines[from].startsWith('@')) {
      const parts = lines[from].split(',').map((x) => x.trim());
      if (parts[0] === '@deck') {
        const dk = Number(parts[1]);
        if (!Number.isInteger(dk) || dk < n || dk > DECK_CARDS) throw new Error('Mazzo non valido');
        deck = dk;
      } else if (parts[0] === '@base') {
        const rounds = Number(parts[1]);
        const scores = parts.slice(2).map(Number);
        if (!Number.isInteger(rounds) || rounds < 0 || scores.length !== n || scores.some((x) => !Number.isInteger(x))) {
          throw new Error('Punto di partenza non valido');
        }
        base = { rounds, scores };
      } else {
        throw new Error('Riga non riconosciuta');
      }
      from++;
    }
    const rows = lines.slice(from).map((line) =>
      line.split(',').map((x) => {
        const v = Number(x.trim());
        if (!Number.isFinite(v)) throw new Error('Punteggio non valido');
        return v;
      })
    );
    if (rows.some((r) => r.length !== n)) throw new Error('Numero punteggi non valido');
    const baseRounds = base ? base.rounds : 0;
    if (rows.length !== Math.max(0, round - 1 - baseRounds)) throw new Error('Numero round non valido');
    const rounds = roundsFor(n, deck);
    if (round > rounds.length + 1) throw new Error('Round oltre la fine della partita');
    if (round === 0) return { names, round, state: null, deck };

    const s = createGame(names, { deck });
    if (base) {
      s.players.forEach((p, i) => (p.score = base.scores[i]));
      s.base = { rounds: base.rounds, scores: Object.fromEntries(s.players.map((p) => [p.id, p.score])) };
    }
    rows.forEach((row, j) => {
      const rd = rounds[baseRounds + j];
      const changes = s.players.map((p, i) => {
        p.score += row[i];
        if (row[i] > 0) p.wins++;
        else if (row[i] < 0) p.losses++;
        return { playerId: p.id, bet: null, taken: null, delta: row[i], score: p.score };
      });
      s.history.push({ round: baseRounds + j + 1, handSize: rd.handSize, pass: rd.pass, mult: rd.multiplier, changes });
    });
    s.roundIndex = round - 1;
    s.phase = s.roundIndex >= rounds.length ? 'finished' : 'dealer';
    return { names, round, state: s, deck };
  }

  /* ------------------------------------------------------------------ */
  /* Parte 2 - Stanza (host) e Client (ogni telefono)                   */
  /* ------------------------------------------------------------------ */

  /*
   * Room vive SOLO sul telefono host ed e' l'unica copia "ufficiale" dei punteggi.
   *
   * Un telefono puo' avere piu' posti (piu' persone che giocano dallo stesso telefono): i posti sono legati al
   * clientId del telefono, non alla connessione.
   *
   * send(peerId, msg): consegna un messaggio JSON a un telefono. Il peerId lo decide il trasporto
   * (per il Bluetooth sara' l'id della connessione). Il telefono dell'host stesso e' il peer 'local'.
   *
   * Messaggi in ingresso (handleMessage):
   *   {t:'join', clientId, name}      entra nella stanza (clientId = id casuale salvato sul telefono,
   *                                   serve a riprendere i propri posti dopo una riconnessione)
   *   {t:'claim', memberId}           prende un posto libero (es. caricato da una partita salvata)
   *   {t:'addLocal', name}            aggiunge un'altra persona su questo telefono (solo prima di iniziare)
   *   {t:'removeLocal', id}           toglie uno dei propri posti (non l'ultimo, solo prima di iniziare)
   *   {t:'act', action}               azione di gioco (vedi reduce)
   *   solo da 'local' (host):
   *   {t:'lobby', op:'add'|'remove'|'move'|'rename'|'deck', ...}, {t:'start'}, {t:'reset'},
   *   {t:'startFrom', lastRound, scores:{memberId: punti}}, {t:'load', names, state}
   * Messaggi in uscita: {t:'sync', members, game, you, mine, isHost} e {t:'err', error}
   */
  class Room {
    constructor({ send }) {
      this.send = send;
      this.members = []; // { id, name, clientId|null }
      this.game = null;
      this.cardsMode = false; // si gioca con le carte nell'app (un giocatore per telefono)
      this.firstDealer = null; // id del posto che fa il primo mazziere (null = l'ultimo della lista)
      this.deck = DECK_CARDS; // carte del mazzo (si riducono per provare con pochi round)
      this.peers = new Map(); // peerId -> clientId
      this.nextId = 1;
    }

    isHost(peerId) {
      return peerId === 'local';
    }

    clientOf(peerId) {
      return this.peers.get(peerId) || null;
    }

    isConnected(clientId) {
      if (!clientId) return false;
      for (const c of this.peers.values()) if (c === clientId) return true;
      return false;
    }

    seatsOf(clientId) {
      return clientId ? this.members.filter((m) => m.clientId === clientId) : [];
    }

    newMember(name, clientId) {
      const m = { id: 'm' + this.nextId++, name: String(name || '').trim() || 'Giocatore', clientId };
      this.members.push(m);
      return m;
    }

    // Modalita' carte possibile solo se ogni giocatore ha un telefono collegato tutto suo.
    cardsOk() {
      if (this.members.length < 2) return false;
      if (!this.members.every((m) => m.clientId && this.isConnected(m.clientId))) return false;
      return new Set(this.members.map((m) => m.clientId)).size === this.members.length;
    }

    firstDealerId() {
      if (this.firstDealer && this.members.some((m) => m.id === this.firstDealer)) return this.firstDealer;
      return this.members.length ? this.members[this.members.length - 1].id : null;
    }

    publicMembers() {
      return this.members.map((m) => ({
        id: m.id,
        name: m.name,
        hasPhone: m.clientId !== null,
        connected: this.isConnected(m.clientId),
      }));
    }

    syncAll() {
      const members = this.publicMembers();
      for (const [peerId, clientId] of this.peers) {
        const mine = this.seatsOf(clientId).map((m) => m.id);
        this.send(peerId, {
          t: 'sync',
          members,
          game: this.game && this.game.cards && this.game.cards.on ? redactGame(this.game, mine) : this.game,
          deck: this.game ? this.game.deck : this.deck,
          firstDealer: this.game ? null : this.firstDealerId(),
          cardsMode: this.game ? !!(this.game.cards && this.game.cards.on) : this.cardsMode,
          cardsOk: this.cardsOk(),
          you: mine[0] || null, // il primo posto (per chi ne ha uno solo)
          mine,
          isHost: this.isHost(peerId),
        });
      }
    }

    peerLeft(peerId) {
      this.peers.delete(peerId);
      this.syncAll();
    }

    handleMessage(peerId, msg) {
      const err = (error) => this.send(peerId, { t: 'err', error });
      if (!msg || typeof msg.t !== 'string') return err('messaggio-non-valido');
      const clientId = this.clientOf(peerId);
      const key = (s) => String(s).trim().toLowerCase();

      switch (msg.t) {
        case 'join': {
          if (!msg.clientId) return err('clientId-mancante');
          this.peers.set(peerId, msg.clientId);
          if (!this.seatsOf(msg.clientId).length) {
            if (!this.game) {
              this.newMember(msg.name, msg.clientId);
            } else {
              // Partita gia' iniziata (o caricata): se c'e' un posto libero con lo stesso nome lo prende,
              // altrimenti resta spettatore finche' non fa 'claim'.
              const free = this.members.find((m) => m.clientId === null && key(m.name) === key(msg.name));
              if (free) free.clientId = msg.clientId;
            }
          }
          return this.syncAll();
        }

        case 'claim': {
          if (!clientId) return err('devi-prima-fare-join');
          const m = this.members.find((x) => x.id === msg.memberId);
          if (!m) return err('posto-sconosciuto');
          if (m.clientId === clientId) return this.syncAll();
          if (m.clientId !== null && this.isConnected(m.clientId)) return err('posto-occupato');
          m.clientId = clientId;
          return this.syncAll();
        }

        case 'addLocal': {
          if (!clientId) return err('devi-prima-fare-join');
          if (this.game) return err('partita-gia-iniziata');
          this.newMember(msg.name, clientId);
          return this.syncAll();
        }

        case 'removeLocal': {
          if (this.game) return err('partita-gia-iniziata');
          const m = this.members.find((x) => x.id === msg.id);
          if (!m || !clientId || m.clientId !== clientId) return err('non-consentito');
          if (this.seatsOf(clientId).length <= 1) return err('ultimo-posto');
          this.members.splice(this.members.indexOf(m), 1);
          return this.syncAll();
        }

        case 'act': {
          if (!this.game) return err('partita-non-iniziata');
          const mine = this.seatsOf(clientId).map((m) => m.id);
          const actor = this.isHost(peerId) ? 'host' : mine.length ? mine : null;
          if (!actor) return err('non-hai-un-posto');
          let action = msg.action;
          if (action && action.type === 'startRound') action = { type: 'startRound', seed: Math.floor(Math.random() * 2147483647) };
          else if (action && typeof action === 'object' && 'seed' in action) { action = { ...action }; delete action.seed; }
          const r = reduce(this.game, action, actor, mine);
          if (!r.ok) return err(r.error);
          this.game = r.state;
          return this.syncAll();
        }

        case 'lobby':
        case 'start':
        case 'startFrom':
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
        if (this.game) {
          // si torna alla lobby con i giocatori nell'ordine in cui si stava giocando; i posti restano
          const pos = new Map(this.game.players.map((p, i) => [p.id, i]));
          this.members.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 999) - (pos.has(b.id) ? pos.get(b.id) : 999));
        }
        this.game = null;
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
        const old = this.members;
        this.members = msg.names.map((name) => {
          const k = old.findIndex((m, j) => !used.has(j) && key(m.name) === key(name));
          if (k >= 0) {
            used.add(k);
            old[k].name = String(name).trim(); // vale il nome scritto nel file salvato
            return old[k];
          }
          return { id: 'm' + this.nextId++, name: String(name).trim() || 'Giocatore', clientId: null };
        });
        if (state) {
          state.players.forEach((p, i) => (p.id = this.members[i].id));
          state.history.forEach((h) => h.changes.forEach((c, i) => (c.playerId = this.members[i].id)));
          if (state.base) {
            const scores = {};
            state.players.forEach((p, i) => (scores[p.id] = Object.values(state.base.scores)[i]));
            state.base.scores = scores;
          }
          this.game = state;
        }
        if (msg.deck) this.deck = msg.deck;
        return this.syncAll();
      }
      if (msg.t === 'start') {
        if (this.game) return err('partita-gia-iniziata');
        if (this.members.length < 2) return err('servono-almeno-2-giocatori');
        if (this.members.length > this.deck) return err('mazzo-troppo-piccolo');
        if (this.cardsMode && !this.cardsOk()) return err('una-persona-per-telefono');
        this.game = createGame(this.members.map((m) => ({ id: m.id, name: m.name })), { deck: this.deck, cards: this.cardsMode });
        const fd = this.firstDealerId();
        if (fd !== this.members[this.members.length - 1].id) {
          const r = reduce(this.game, { type: 'setDealer', player: fd }, 'host');
          if (r.ok) this.game = r.state;
        }
        return this.syncAll();
      }
      // Parti da punteggi gia' fatti: ultimo round giocato + totale di ogni giocatore (msg.scores per id del posto).
      if (msg.t === 'startFrom') {
        if (this.game) return err('partita-gia-iniziata');
        if (this.members.length < 2) return err('servono-almeno-2-giocatori');
        const scores = msg.scores || {};
        if (this.cardsMode && !this.cardsOk()) return err('una-persona-per-telefono');
        try {
          this.game = createGameFromTotals(
            this.members.map((m) => {
              const raw = scores[m.id];
              return { id: m.id, name: m.name, score: raw === undefined || raw === '' ? 0 : Number(raw) };
            }),
            Number(msg.lastRound === undefined || msg.lastRound === '' ? 0 : msg.lastRound),
            { deck: this.deck, cards: this.cardsMode }
          );
        } catch (e) {
          return err(['round-non-valido', 'punteggio-non-valido'].includes(e.message) ? e.message : this.members.length > this.deck ? 'mazzo-troppo-piccolo' : 'file-non-valido');
        }
        return this.syncAll();
      }
      // lobby: possibile solo prima dell'inizio
      if (this.game) return err('partita-gia-iniziata');
      const i = this.members.findIndex((m) => m.id === msg.id);
      switch (msg.op) {
        case 'add': // un'altra persona che gioca da questo telefono (quello dell'host)
          this.newMember(msg.name, this.clientOf(peerId));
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
        case 'deck': {
          const dk = Number(msg.value);
          if (!Number.isInteger(dk) || dk < 2 || dk > DECK_CARDS) return err('mazzo-non-valido');
          this.deck = dk;
          break;
        }
        case 'cards':
          this.cardsMode = !!msg.value;
          break;
        case 'dealer':
          if (i < 0) return err('posto-sconosciuto');
          this.firstDealer = this.members[i].id;
          break;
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
    addLocal(name) {
      this.send({ t: 'addLocal', name });
    }
    removeLocal(id) {
      this.send({ t: 'removeLocal', id });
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
    SUITS,
    RANKS,
    FULL_DECK,
    legalCards,
    trickWinner,
    redactGame,
    buildRounds,
    roundsFor,
    scoreFor,
    createGame,
    createGameFromTotals,
    startIndex,
    derive,
    standings,
    reduce,
    exportText,
    importText,
    Room,
    Client,
  };
});
