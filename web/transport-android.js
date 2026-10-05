/*
 * Trasporto Android: parla con NearbyBridge.kt (window.AndroidNearby) che usa Google Nearby Connections.
 * Stessa interfaccia di transport-broadcast.js. Kotlin richiama window.__nearby.emit(tipo, dati).
 */
(function () {
  'use strict';
  if (!window.AndroidNearby) return;
  const A = window.AndroidNearby;

  let hostCb = null; // callback quando faccio da host
  let clientCb = null; // callback quando mi collego a un host
  let clientHostId = null;
  let scanCb = null;
  const found = new Map(); // endpointId -> name

  const pushHosts = () => scanCb && scanCb(Array.from(found, ([id, name]) => ({ id, name })));

  window.__nearby = {
    emit(type, p) {
      switch (type) {
        case 'found':
          found.set(p.id, p.name);
          pushHosts();
          break;
        case 'lost':
          found.delete(p.id);
          pushHosts();
          break;
        case 'connected':
          if (hostCb && p.incoming) hostCb.onConnected(p.id);
          else if (clientCb && p.id === clientHostId) clientCb.onConnected();
          break;
        case 'connectFailed':
          if (clientCb && p.id === clientHostId) {
            const cb = clientCb;
            clientCb = null;
            cb.onFailed(p.message || 'connessione-rifiutata');
          }
          break;
        case 'disconnected':
          if (hostCb && !(clientCb && p.id === clientHostId)) hostCb.onDisconnected(p.id);
          else if (clientCb && p.id === clientHostId) {
            const cb = clientCb;
            clientCb = null;
            clientHostId = null;
            cb.onDisconnected();
          }
          break;
        case 'message':
          try {
            const msg = JSON.parse(p.data);
            if (hostCb && !(clientCb && p.id === clientHostId)) hostCb.onMessage(p.id, msg);
            else if (clientCb && p.id === clientHostId) clientCb.onMessage(msg);
          } catch (e) { /* messaggio rovinato: ignorato */ }
          break;
        case 'fileOpened':
          window.Platform._fileOpened(p.text);
          break;
        case 'error':
          if (Net.onError) Net.onError(p.message || 'errore');
          break;
      }
    },
  };

  const Net = {
    kind: 'android',
    onError: null,

    hostStart(name, cb) {
      hostCb = cb;
      A.startHosting(name);
    },
    hostStop() {
      hostCb = null;
      A.stopHosting();
    },
    scanStart(onHosts) {
      scanCb = onHosts;
      found.clear();
      A.startScanning();
      onHosts([]);
    },
    scanStop() {
      scanCb = null;
      A.stopScanning();
    },
    connect(hostId, cb, myName) {
      clientCb = cb;
      clientHostId = hostId;
      A.requestConnection(myName || 'Giocatore', hostId);
    },
    sendToPeer(peerId, msg) {
      A.send(peerId, JSON.stringify(msg));
    },
    sendToHost(msg) {
      if (clientHostId) A.send(clientHostId, JSON.stringify(msg));
    },
    disconnect() {
      if (clientHostId) A.disconnect(clientHostId);
      clientCb = null;
      clientHostId = null;
    },
  };
  window.Net = Net;
})();
