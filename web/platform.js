/*
 * Salvare e aprire file di testo (.txt delle partite).
 * Su Android usa il selettore file di sistema (via AndroidNearby), nel browser usa download / input file.
 */
(function () {
  'use strict';
  let pendingOpen = null;

  const Platform = {
    saveText(filename, text) {
      if (window.AndroidNearby) {
        window.AndroidNearby.saveText(filename, text);
        return;
      }
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    },

    // Ritorna una Promise col testo del file scelto, oppure null se annullato.
    openText() {
      return new Promise((resolve) => {
        if (window.AndroidNearby) {
          pendingOpen = resolve;
          window.AndroidNearby.openText();
          return;
        }
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'text/plain,.txt';
        input.onchange = async () => {
          const f = input.files && input.files[0];
          resolve(f ? await f.text() : null);
        };
        input.click();
      });
    },

    // Chiamata da Android quando l'utente ha scelto (text) o annullato (null) il file.
    _fileOpened(text) {
      if (pendingOpen) pendingOpen(text);
      pendingOpen = null;
    },
  };

  window.Platform = Platform;
})();
