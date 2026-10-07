/*
 * Trasporto "finto" per provare l'app nel browser: le finestre dello stesso computer si parlano
 * con BroadcastChannel. Serve solo a sviluppare e testare; sul telefono si usa transport-android.js.
 *
 * Interfaccia Net (uguale per tutti i trasporti):
 *   kind
 *   hostStart(name, {onConnected(peerId), onDisconnected(peerId), onMessage(peerId, msg)})
 *   hostStop()
 *   scanStart(onHosts)  onHosts([{id, name}])      scanStop()
 *   connect(hostId, {onConnected(), onDisconnected(), onMessage(msg), onFailed(reason)}, myName)
 *   sendToPeer(peerId, msg)    sendToHost(msg)    disconnect()
 *   onError  (funzione impostata dall'app: onError(testo))
 */
(function () {
  'use strict';
  if (window.AndroidNearby || window.Net || typeof BroadcastChannel === 'undefined') return;

  const myId = 'b' + Math.random().toString(36).slice(2, 8);
  const ch = new BroadcastChannel('presina-demo');
  let host = null; // { name, cb, peers:Set, timer }
  let client = null; // { hostId, cb, timer }
  let scan = null; // { onHosts, hosts:Map, timer }

  const post = (m) => ch.postMessage(Object.assign({ from: myId }, m));

  function pushHosts() {
    if (!scan) return;
    const now = Date.now();
    for (const [id, h] of scan.hosts) if (now - h.seen > 2500) scan.hosts.delete(id);
    scan.onHosts(Array.from(scan.hosts, ([id, h]) => ({ id, name: h.name })));
  }

  ch.onmessage = (e) => {
    const m = e.data;
    if (m.from === myId) return;
    if (m.k === 'who' && host) post({ k: 'ad', name: host.name });
    else if (m.k === 'ad' && scan) {
      scan.hosts.set(m.from, { name: m.name, seen: Date.now() });
      pushHosts();
    } else if (m.k === 'req' && host && m.to === myId) {
      host.peers.add(m.from);
      post({ k: 'acc', to: m.from });
      host.cb.onConnected(m.from);
    } else if (m.k === 'acc' && client && m.to === myId && m.from === client.hostId) {
      clearTimeout(client.timer);
      client.cb.onConnected();
    } else if (m.k === 'msg' && m.to === myId) {
      const msg = JSON.parse(m.data);
      if (host && host.peers.has(m.from)) host.cb.onMessage(m.from, msg);
      else if (client && m.from === client.hostId) client.cb.onMessage(msg);
    } else if (m.k === 'bye' && m.to === myId) {
      if (host && host.peers.delete(m.from)) host.cb.onDisconnected(m.from);
      else if (client && m.from === client.hostId) {
        const cb = client.cb;
        client = null;
        cb.onDisconnected();
      }
    }
  };

  window.addEventListener('beforeunload', () => Net.disconnect() || Net.hostStop());

  const Net = {
    kind: 'broadcast',
    onError: null,

    hostStart(name, cb) {
      host = { name, cb, peers: new Set() };
      host.timer = setInterval(() => post({ k: 'ad', name }), 700);
      post({ k: 'ad', name });
    },
    hostStop() {
      if (!host) return;
      clearInterval(host.timer);
      for (const p of host.peers) post({ k: 'bye', to: p });
      host = null;
    },
    scanStart(onHosts) {
      scan = { onHosts, hosts: new Map() };
      scan.timer = setInterval(() => { post({ k: 'who' }); pushHosts(); }, 800);
      post({ k: 'who' });
      onHosts([]);
    },
    scanStop() {
      if (scan) clearInterval(scan.timer);
      scan = null;
    },
    connect(hostId, cb) {
      client = { hostId, cb };
      post({ k: 'req', to: hostId });
      client.timer = setTimeout(() => {
        if (client && client.hostId === hostId) { client = null; cb.onFailed('timeout'); }
      }, 4000);
    },
    sendToPeer(peerId, msg) {
      post({ k: 'msg', to: peerId, data: JSON.stringify(msg) });
    },
    sendToHost(msg) {
      if (client) post({ k: 'msg', to: client.hostId, data: JSON.stringify(msg) });
    },
    disconnect() {
      if (!client) return false;
      post({ k: 'bye', to: client.hostId });
      clearTimeout(client.timer);
      client = null;
      return false;
    },
    // Solo per i test: simula la perdita del collegamento dal lato del giocatore.
    _simulateLoss() {
      if (!client) return;
      const cb = client.cb;
      post({ k: 'bye', to: client.hostId });
      client = null;
      cb.onDisconnected();
    },
  };
  window.Net = Net;
})();
