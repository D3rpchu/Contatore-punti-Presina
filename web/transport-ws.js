/*
 * Trasporto "browser": per chi entra da un link (es. un iPhone) invece che dall'app.
 * Si collega con un WebSocket al telefono che fa da server (stessa pagina, stesso indirizzo).
 * Stessa interfaccia degli altri trasporti, ma si puo' solo entrare in una stanza, non crearla.
 * Si attiva solo se la pagina arriva da http(s) con ?join nell'indirizzo e non e' dentro l'app Android.
 */
(function () {
  'use strict';
  if (window.AndroidNearby || !/^https?:$/.test(location.protocol)) return;
  if (!new URLSearchParams(location.search).has('join')) return;

  let ws = null;
  let cb = null;
  let closedByMe = false;

  const Net = {
    kind: 'ws',
    onError: null,
    roomName: '',

    // Il nome della stanza lo da' il telefono server (/info). Una sola "stanza": quella di questo indirizzo.
    scanStart(onHosts) {
      Net._scan = true;
      const ask = () => {
        if (!Net._scan) return;
        fetch('/info', { cache: 'no-store' })
          .then((r) => r.json())
          .then((j) => { Net.roomName = j.name || 'Stanza'; if (Net._scan) onHosts([{ id: 'server', name: Net.roomName }]); })
          .catch(() => { if (Net._scan) onHosts([]); })
          .finally(() => { if (Net._scan) Net._timer = setTimeout(ask, 2000); });
      };
      ask();
    },
    scanStop() { Net._scan = false; clearTimeout(Net._timer); },

    connect(hostId, callbacks) {
      cb = callbacks;
      closedByMe = false;
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const sock = new WebSocket(`${proto}//${location.host}/ws`);
      ws = sock;
      sock.onopen = () => { if (ws === sock) cb.onConnected(); };
      sock.onmessage = (e) => {
        try { if (ws === sock) cb.onMessage(JSON.parse(e.data)); } catch (err) { /* messaggio rovinato: ignorato */ }
      };
      sock.onerror = () => { /* segue onclose */ };
      sock.onclose = () => {
        if (ws !== sock) return;
        ws = null;
        const c = cb;
        if (closedByMe) return;
        if (sock._opened === false) c.onFailed('server-non-raggiungibile'); else c.onDisconnected();
      };
      sock.addEventListener('open', () => { sock._opened = true; });
      sock._opened = false;
    },
    sendToHost(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); },
    disconnect() {
      closedByMe = true;
      if (ws) { try { ws.close(); } catch (e) { /* gia' chiuso */ } }
      ws = null;
    },
  };
  window.Net = Net;
})();
