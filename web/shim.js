// Puente para el iPhone (y para el navegador): hace el papel del "window.pikafy" que en Windows pone Electron.
// - Datos: se guardan en este dispositivo (y tu cuenta ya sincroniza la biblioteca en la nube).
// - Letras, Deezer y portadas: las pide la app nativa (sin CORS). En un navegador normal, algunas no estarán.
// - Actualizaciones: la interfaz se descarga de GitHub Pages cada vez que abres la app; aquí solo se avisa si hay otra más nueva.
(() => {
  if (window.pikafy) return;
  const native = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.native;
  const ask = (op, arg) => (native ? native.postMessage({ op, arg: arg == null ? '' : String(arg) }).catch(() => null) : Promise.resolve(null));
  const KEYS = ['favorites', 'playlists', 'ytKey', 'volume', 'recent', 'profile', 'offsets', 'myLyrics', 'animate', 'avatar', 'following', 'plays', 'cloud', 'sync', 'seen', 'share', 'last', 'liveYt', 'saver', 'libW', 'sideW', 'disc'];
  const STORE = 'pikafy.data';
  const read = () => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } };
  const lookUp = async () => {
    try {
      const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
      const j = await r.json();
      return typeof j.version === 'string' ? { version: j.version, notes: Array.isArray(j.notes) ? j.notes.map(String) : [] } : null;
    } catch { return null; }
  };
  const first = lookUp();
  const same = (a, b) => a.localeCompare(b, undefined, { numeric: true }) === 0;
  const never = () => null;
  window.pikafy = {
    load: async () => ({ profile: 'iPhone', ...read() }),
    save: async (d) => {
      const patch = {};
      for (const k of KEYS) if (d && d[k] !== undefined) patch[k] = d[k];
      try { localStorage.setItem(STORE, JSON.stringify({ ...read(), ...patch })); } catch {}
    },
    version: async () => (await first)?.version || '0',
    versionInfo: async () => (await first) || { version: '0', notes: [] },
    checkUpdate: async (manual) => {
      const [now, mine] = [await lookUp(), await first];
      if (now && mine && !same(now.version, mine.version)) return { available: now };
      return manual ? { available: null, message: `Pikafy en el iPhone se actualiza sola al abrirla. Tienes la ${mine ? mine.version : 'última'}.` } : {};
    },
    installUpdate: async () => { location.reload(); return null; },
    update: async () => 'Instalar desde un archivo no está disponible en el iPhone.',
    ready: async () => {},
    sidecar: async () => null,
    library: async () => [],
    pickFolder: async () => [],
    lyricsOvh: (artist, title) => ask("lyricsOvh", JSON.stringify([artist, title])),
    deezer: (p) => ask('deezer', p),
    geniusSearch: async (q) => (await ask('geniusSearch', q)) || [],
    geniusPage: (url) => ask('geniusPage', url),
    artData: (url) => ask('artData', url),
    onControl: never,
  };
  document.documentElement.classList.add('web');
  if (native) document.documentElement.classList.add('ios');
  // Los enlaces externos se abren en Safari.
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href]');
    if (a && /^https:/.test(a.href) && new URL(a.href).origin !== location.origin) { e.preventDefault(); if (native) ask('openExternal', a.href); else window.open(a.href, '_blank', 'noopener'); }
  }, true);
})();
