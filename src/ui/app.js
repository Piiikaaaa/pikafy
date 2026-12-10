const $ = (s) => document.querySelector(s);
const audio = new Audio();
const NAMES = { youtube: 'YouTube', audius: 'Audius', radio: 'Radio', local: 'Mi música' };
const state = { view: 'home', recent: [], profile: '', offsets: {}, repo: '', version: '', home: {}, group: null, filter: 'all', query: '', results: {}, library: [], favorites: [], playlists: [], ytKey: '', volume: 80, queue: [], index: -1, shuffle: false, repeat: false };
let yt = null, ytReady = null, searchRun = 0, loadRun = 0, failures = 0;

// Los textos remotos se insertan siempre como texto, nunca como HTML.
function el(tag, props = {}, ...kids) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
}
const key = (t) => `${t.source}:${t.id}`;
const current = () => state.queue[state.index];
const save = () => window.pikafy.save(state);
const time = (s) => (isFinite(s) && s > 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '0:00');
const decode = (s) => new DOMParser().parseFromString(s, 'text/html').documentElement.textContent;
let toastTimer;
function toast(msg) {
  $('#toast').textContent = msg;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('#toast').hidden = true), 3500);
}

/* ---------- Fuentes ---------- */
async function json(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
async function searchAudius(q) {
  const path = q ? `search?query=${encodeURIComponent(q)}&` : 'trending?';
  const { data } = await json(`https://api.audius.co/v1/tracks/${path}app_name=pikafy`);
  return (data || []).slice(0, 25).map((t) => ({ source: 'audius', id: String(t.id), title: t.title, artist: t.user?.name || '', art: t.artwork?.['150x150'] }));
}
async function searchRadio(q) {
  const params = new URLSearchParams({ limit: 25, hidebroken: true, order: 'clickcount', reverse: true });
  // Se busca por nombre de emisora y por género.
  const queries = q ? [{ name: q }, { tag: q.toLowerCase() }] : [{ countrycode: 'ES' }];
  let error;
  for (const host of ['de1', 'de2', 'fi1']) {
    try {
      const lists = await Promise.all(queries.map((extra) => json(`https://${host}.api.radio-browser.info/json/stations/search?${params}&${new URLSearchParams(extra)}`)));
      const unique = new Map(lists.flat().filter((s) => !s.hls && s.url_resolved).map((s) => [s.stationuuid, s]));
      return [...unique.values()].slice(0, 30).map((s) => ({ source: 'radio', id: s.stationuuid, title: s.name.trim(), artist: [s.country, s.tags?.split(',')[0]].filter(Boolean).join(' · '), art: s.favicon, url: s.url_resolved }));
    } catch (e) { error = e; }
  }
  throw error;
}
function youtubeId(text) {
  const m = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/))([\w-]{11})/.exec(text);
  return m && m[1];
}
async function searchYouTube(q) {
  const link = youtubeId(q);
  if (link) return [{ source: 'youtube', id: link, title: 'Vídeo del enlace', artist: 'YouTube', art: `https://i.ytimg.com/vi/${link}/default.jpg` }];
  if (!q) return [];
  if (!state.ytKey) throw new Error('falta la clave gratuita (ver Ajustes). También puedes pegar un enlace.');
  const params = new URLSearchParams({ part: 'snippet', type: 'video', videoCategoryId: '10', videoEmbeddable: 'true', maxResults: 25, q, key: state.ytKey });
  const data = await json(`https://www.googleapis.com/youtube/v3/search?${params}`).catch((e) => {
    throw new Error(`YouTube rechazó la búsqueda (${e.message}). Revisa la clave o el límite diario.`);
  });
  return data.items.map((i) => ({ source: 'youtube', id: i.id.videoId, title: decode(i.snippet.title), artist: decode(i.snippet.channelTitle), art: i.snippet.thumbnails?.default?.url }));
}
const searchLocal = async (q) => state.library.filter((t) => `${t.title} ${t.artist}`.toLowerCase().includes(q.toLowerCase())).slice(0, 100);
const SOURCES = { youtube: searchYouTube, audius: searchAudius, radio: searchRadio, local: searchLocal };

async function search() {
  const run = ++searchRun;
  const q = state.query.trim();
  const wanted = state.filter === 'all' ? Object.keys(SOURCES) : [state.filter];
  state.results = Object.fromEntries(wanted.map((s) => [s, { loading: true }]));
  render();
  await Promise.all(wanted.map(async (s) => {
    let result;
    try { result = { tracks: await SOURCES[s](q) }; } catch (e) { result = { error: e.message }; }
    if (run !== searchRun) return;
    state.results[s] = result;
    if (state.view === 'search') renderContent();
  }));
}

/* ---------- Reproducción ---------- */
function loadYouTube() {
  ytReady ||= new Promise((resolve, reject) => {
    const fail = () => { ytReady = null; yt = null; reject(new Error('No se pudo cargar YouTube')); };
    const timer = setTimeout(fail, 15000);
    const create = () => {
      yt = new YT.Player('yt', {
        width: 340, height: 220, playerVars: { origin: location.origin },
        events: {
          onReady: () => { clearTimeout(timer); resolve(yt); },
          onStateChange: (e) => {
            if (current()?.source !== 'youtube') return;
            if (e.data === YT.PlayerState.ENDED) ended();
            if (e.data === YT.PlayerState.PLAYING) {
              failures = 0;
              const info = yt.getVideoData();
              const t = current();
              if (t.title === 'Vídeo del enlace' && info.title) { t.title = info.title; t.artist = info.author; save(); showNow(); render(); }
            }
            updatePlayButton();
          },
          onError: () => { if (current()?.source === 'youtube') failed(); },
        },
      });
    };
    if (window.YT?.Player) return create();
    window.onYouTubeIframeAPIReady = create;
    document.head.append(el('script', { src: 'https://www.youtube.com/iframe_api', onerror: () => { clearTimeout(timer); fail(); } }));
  });
  return ytReady;
}
function stopAll() {
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  yt?.stopVideo?.();
}
async function start() {
  const t = current();
  if (!t) return;
  state.recent = [t, ...state.recent.filter((r) => key(r) !== key(t))].slice(0, 30);
  save();
  const run = ++loadRun;
  stopAll();
  updateSide();
  showNow();
  render();
  try {
    if (t.source === 'youtube') {
      const player = await loadYouTube();
      if (run !== loadRun) return;
      player.setVolume(state.volume);
      // Minimizada, el vídeo queda preparado pero no suena sin verse.
      if (document.hidden) player.cueVideoById(t.id); else player.loadVideoById(t.id);
    } else {
      audio.src = t.source === 'local' ? `/local/${t.id}` : t.source === 'radio' ? t.url : `https://api.audius.co/v1/tracks/${encodeURIComponent(t.id)}/stream?app_name=pikafy`;
      await audio.play();
    }
  } catch (e) {
    // AbortError: se cambió de canción o se pausó mientras cargaba.
    if (run === loadRun && e.name !== 'AbortError') failed();
  }
}
let failedRun = 0;
function failed() {
  if (failedRun === loadRun) return;
  failedRun = loadRun;
  toast(`No se puede reproducir "${current().title}"`);
  if (++failures < 5 && state.index < state.queue.length - 1) { state.index++; start(); }
}
function playFrom(list, i) {
  state.queue = [...list];
  state.index = i;
  failures = 0;
  start();
}
function next() {
  if (!state.queue.length) return;
  if (state.shuffle && state.queue.length > 1) {
    let i;
    do i = Math.floor(Math.random() * state.queue.length); while (i === state.index);
    state.index = i;
  } else state.index = (state.index + 1) % state.queue.length;
  start();
}
function prev() {
  if (!state.queue.length) return;
  state.index = (state.index - 1 + state.queue.length) % state.queue.length;
  start();
}
function ended() {
  if (state.repeat) return start();
  if (state.shuffle || state.index < state.queue.length - 1) next();
}
const isPlaying = () => (current()?.source === 'youtube' ? yt?.getPlayerState?.() === 1 : !audio.paused);
function toggle() {
  const t = current();
  if (!t) return;
  if (t.source === 'youtube') { if (isPlaying()) yt.pauseVideo(); else yt?.playVideo?.(); }
  else if (audio.paused) audio.play().catch(() => {});
  else audio.pause();
}
const updatePlayButton = () => $('#play').replaceChildren(icon(isPlaying() ? 'pause' : 'play'));
function showNow() {
  const t = current();
  $('#title').textContent = t?.title || 'Nada sonando';
  $('#artist').textContent = t ? `${t.artist} · ${NAMES[t.source]}` : '';
  $('#art').replaceChildren(cover(t?.art));
}

/* ---------- Inicio y biblioteca ---------- */
// Iconos propios de trazo, en una cuadrícula de 24x24.
const ICONS = {
  lyrics: '<path d="M4 4h16v13H11l-5 4v-4H4z"/><path d="M8 9h3v3H8zM13 9h3v3h-3z"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/>',
  home: '<path d="M4 11 12 4l8 7v9h-5v-6H9v6H4z"/>',
  grid: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z"/>',
  radio: '<circle cx="12" cy="12" r="2"/><path d="M8 8a6 6 0 0 0 0 8m8-8a6 6 0 0 1 0 8M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14"/>',
  library: '<path d="M7 3h10M4 7h16v14H4z"/><path d="M11 17v-6l4-1"/><circle cx="9.5" cy="17" r="1.5"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>',
  mic: '<path d="M14 4a4 4 0 0 1 6 6l-3 1-4-4zM13 8l-9 11 1 1 11-9"/>',
  album: '<path d="M7 4h10M5 8h14v13H5z"/>',
  note: '<path d="M10 18V5l8-2v12"/><circle cx="7.5" cy="18" r="2.5"/><circle cx="15.5" cy="15" r="2.5"/>',
  playlist: '<path d="M4 6h11M4 11h8M4 16h6M18 17V8l3 1"/><circle cx="15.5" cy="17" r="2.5"/>',
  star: '<path d="M4 4h16v16H4z"/><path d="m12 7 1.5 3 3.3.5-2.4 2.3.6 3.3-3-1.6-3 1.6.6-3.3-2.4-2.3 3.3-.5z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>',
  shuffle: '<path d="M3 7h4l9 10h5M3 17h4l9-10h5M18 4l3 3-3 3M18 14l3 3-3 3"/>',
  repeat: '<path d="M4 12V9a2 2 0 0 1 2-2h14M17 4l3 3-3 3M20 12v3a2 2 0 0 1-2 2H4M7 20l-3-3 3-3"/>',
  prev: '<path class="fill" d="M12 6v12l-9-6zM21 6v12l-9-6z"/>',
  next: '<path class="fill" d="M3 6l9 6-9 6zM12 6l9 6-9 6z"/>',
  play: '<path class="fill" d="M7 4l13 8-13 8z"/>',
  pause: '<path class="fill" d="M6 5h4v14H6zM14 5h4v14h-4z"/>',
  volume: '<path class="fill" d="M3 9h4l5-4v14l-5-4H3z"/><path d="M16 9a4 4 0 0 1 0 6"/>',
  queue: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',
};
function icon(name) {
  const span = el('span', { className: 'icon' });
  span.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[name]}</svg>`;
  return span;
}
const paintIcons = () => document.querySelectorAll('[data-icon]').forEach((n) => n.prepend(icon(n.dataset.icon)));

function cover(art) {
  const box = el('div', { className: 'cover' }, icon('note'));
  if (art) box.append(el('img', { src: art.replace('/default.jpg', '/hqdefault.jpg').replace('150x150', '480x480'), alt: '', onerror() { this.remove(); } }));
  return box;
}
const card = (title, subtitle, art, onclick) =>
  el('button', { className: 'card', onclick }, cover(art), el('strong', { textContent: title }), el('span', { textContent: subtitle }));
const trackCards = (list) => el('div', { className: 'cards' }, ...list.map((t, i) => card(t.title, t.artist, t.art, () => playFrom(list, i))));
function hero(kicker, title, subtitle, color, list, art) {
  const b = el('button', { className: `hero ${color}`, onclick: () => (list.length ? playFrom(list, 0) : toast('Todavía no hay nada que reproducir aquí')) });
  if (art) b.append(cover(art));
  b.append(el('div', { className: 'caption' }, el('small', { textContent: kicker }), el('strong', { textContent: title }), el('span', { textContent: subtitle })));
  return b;
}
async function loadHome() {
  await Promise.all([['audius', searchAudius], ['radio', searchRadio]].map(async ([k, fn]) => {
    try { state.home[k] = await fn(''); } catch { state.home[k] = []; }
    if (['home', 'new', 'radio'].includes(state.view)) renderContent();
  }));
}
function homeView() {
  const { audius = [], radio = [] } = state.home;
  const last = state.recent[0];
  const nodes = [
    el('h3', { textContent: 'Top selecciones para ti' }),
    el('div', { className: 'heroes' },
      hero('Novedad', audius[0]?.title || 'Tendencias', audius[0]?.artist || 'Audius', 'dusk', audius, audius[0]?.art),
      hero('Volver a escuchar', last?.title || 'Tu historial', last?.artist || 'Aún vacío', 'sand', state.recent, last?.art),
      hero('Hecho para ti', `Emisora de ${state.profile || 'ti'}`, 'Radios en directo', 'pink', radio),
      hero('Tus favoritos', 'Mezcla personal', `${state.favorites.length} canciones`, 'orange', state.favorites)),
  ];
  if (last) nodes.push(el('h3', { textContent: 'Reproducciones recientes' }), trackCards(state.recent.slice(0, 15)));
  if (audius.length) nodes.push(el('h3', { textContent: 'Tendencias' }), trackCards(audius.slice(0, 15)));
  return nodes;
}
function groupView(field, empty) {
  const all = new Map([...state.library, ...state.favorites, ...state.playlists.flatMap((p) => p.tracks)].map((t) => [key(t), t]));
  const groups = new Map();
  for (const t of all.values()) {
    if (!t[field]) continue;
    if (!groups.has(t[field])) groups.set(t[field], []);
    groups.get(t[field]).push(t);
  }
  if (state.group && groups.has(state.group)) return [el('h3', { textContent: state.group }), ...rows(groups.get(state.group))];
  if (!groups.size) return [note(empty)];
  return [el('div', { className: 'cards wrap' }, ...[...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, list]) =>
    card(name, `${list.length} canciones`, list.find((t) => t.art)?.art, () => { state.group = name; renderContent(); })))];
}

/* ---------- Interfaz ---------- */
function trackRow(t, list, i, playlist) {
  const fav = state.favorites.some((f) => key(f) === key(t));
  const art = t.art ? el('img', { src: t.art, alt: '', onerror() { this.replaceWith(el('div', { className: 'noimg' })); } }) : el('div', { className: 'noimg' });
  const heart = el('button', { className: `heart${fav ? ' on' : ''}`, textContent: fav ? '♥' : '♡', title: 'Favorito', onclick: () => {
    state.favorites = fav ? state.favorites.filter((f) => key(f) !== key(t)) : [...state.favorites, t];
    save(); renderContent();
  } });
  const row = el('div', { className: `row${current() && key(current()) === key(t) ? ' playing' : ''}` },
    art,
    el('button', { className: 'text', onclick: () => playFrom(list, i) }, el('strong', { textContent: t.title }), el('span', { textContent: t.artist })),
    el('span', { className: 'tag', textContent: NAMES[t.source] }),
    heart);
  if (state.playlists.length) {
    const add = el('select', { title: 'Añadir a lista', onchange: () => {
      const p = state.playlists[add.value];
      if (!p.tracks.some((x) => key(x) === key(t))) p.tracks.push(t);
      save(); toast(`Añadida a ${p.name}`); add.value = '';
    } }, el('option', { value: '', textContent: '+ Lista' }), ...state.playlists.map((p, n) => el('option', { value: n, textContent: p.name })));
    row.append(add);
  }
  if (playlist) row.append(el('button', { textContent: '✕', title: 'Quitar de la lista', onclick: () => { playlist.tracks.splice(i, 1); save(); renderContent(); } }));
  return row;
}
const rows = (list, playlist) => list.map((t, i) => trackRow(t, list, i, playlist));
const note = (text) => el('p', { textContent: text });
const openList = () => state.playlists[Number(state.view.split(':')[1])];

function renderHeader() {
  const h = $('#header');
  if (state.view === 'search') {
    const input = el('input', { value: state.query, placeholder: '¿Qué quieres escuchar? (o pega un enlace de YouTube)', type: 'search' });
    const form = el('form', { onsubmit: (e) => { e.preventDefault(); state.query = input.value; search(); } }, input);
    const chips = [['all', 'Todo'], ...Object.entries(NAMES)].map(([id, name]) => el('button', { className: `chip${state.filter === id ? ' on' : ''}`, textContent: name, onclick: () => { state.query = input.value; state.filter = id; search(); } }));
    h.replaceChildren(form, ...chips);
    return;
  }
  const p = state.view.startsWith('list:') ? openList() : null;
  const title = p?.name || { home: 'Inicio', new: 'Novedades', radio: 'Radio', added: 'Añadido recientemente', artists: 'Artistas', albums: 'Álbumes', local: 'Canciones', favorites: 'Canciones favoritas', playlists: 'Todas las playlists', queue: 'Cola', settings: 'Ajustes' }[state.view];
  h.replaceChildren(el('h2', { textContent: title }));
  if (['local', 'added'].includes(state.view)) h.append(el('button', { className: 'primary', textContent: 'Elegir carpeta', onclick: async () => { state.library = await window.pikafy.pickFolder(); render(); } }));
  if (p) h.append(el('button', { className: 'chip', textContent: 'Borrar lista', onclick() {
    // Pide un segundo clic antes de borrar.
    if (this.textContent !== '¿Seguro?') { this.textContent = '¿Seguro?'; return; }
    state.playlists.splice(state.playlists.indexOf(p), 1); state.view = 'playlists'; save(); render();
  } }));
}
function renderContent() {
  const c = $('#content');
  const scroll = c.scrollTop;
  let nodes = [];
  if (state.view === 'search') {
    for (const [s, r] of Object.entries(state.results)) {
      nodes.push(el('h3', { textContent: NAMES[s] }));
      if (r.loading) nodes.push(note('Buscando…'));
      else if (r.error) nodes.push(note(`No disponible: ${r.error}`));
      else if (!r.tracks.length) nodes.push(note(s === 'youtube' && !state.query ? 'Escribe algo para buscar en YouTube.' : 'Sin resultados.'));
      else nodes.push(...rows(r.tracks));
    }
  } else if (state.view === 'home') nodes = homeView();
  else if (state.view === 'new') nodes = state.home.audius?.length ? [trackCards(state.home.audius)] : [note('Sin novedades ahora mismo. Comprueba tu conexión.')];
  else if (state.view === 'radio') nodes = state.home.radio?.length ? [trackCards(state.home.radio)] : [note('No se han podido cargar las radios. Comprueba tu conexión.')];
  else if (state.view === 'added') nodes = state.library.length ? rows([...state.library].sort((x, y) => y.added - x.added).slice(0, 100)) : [note('Elige tu carpeta de música.')];
  else if (state.view === 'artists') nodes = groupView('artist', 'Aquí aparecerán los artistas de tu música, favoritos y listas.');
  else if (state.view === 'albums') nodes = groupView('album', 'Cada carpeta de tu música aparece aquí como un álbum.');
  else if (state.view === 'playlists') nodes = state.playlists.length ? [el('div', { className: 'cards wrap' }, ...state.playlists.map((p, i) => card(p.name, `${p.tracks.length} canciones`, p.tracks.find((t) => t.art)?.art, () => go(`list:${i}`))))] : [note('Crea una lista con el botón + de Playlists.')];
  else if (state.view === 'local') nodes = state.library.length ? rows(state.library) : [note('Elige la carpeta donde tienes tus MP3, FLAC, M4A, OGG o WAV.')];
  else if (state.view === 'favorites') nodes = state.favorites.length ? rows(state.favorites) : [note('Pulsa ♡ en cualquier canción para guardarla aquí.')];
  else if (state.view === 'queue') nodes = state.queue.length ? rows(state.queue) : [note('La cola está vacía.')];
  else if (state.view === 'settings') {
    const name = el('input', { value: state.profile, maxLength: 40 });
    const repo = el('input', { value: state.repo, placeholder: 'usuario/pikafy', size: 32 });
    const lookUp = el('button', { className: 'primary', textContent: 'Buscar actualizaciones', onclick: async () => {
      // Admite también la dirección completa del repositorio.
      state.repo = repo.value = repo.value.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/(\.git)?\/*$/, '');
      save();
      lookUp.disabled = true;
      const msg = await window.pikafy.checkUpdate(state.repo, true);
      lookUp.disabled = false;
      if (msg) toast(msg);
    } });
    const input = el('input', { type: 'password', value: state.ytKey, placeholder: 'Clave de API de YouTube', size: 48 });
    nodes = [
      el('h3', { textContent: 'Actualizaciones' }),
      el('p', { textContent: `Versión instalada: ${state.version}` }),
      el('p', {}, 'Repositorio de GitHub: ', repo, ' ', lookUp),
      el('p', {}, el('button', { className: 'chip', textContent: 'Instalar desde un archivo…', onclick: async () => { const msg = await window.pikafy.update(); if (msg) toast(msg); } })),
      el('h3', { textContent: 'Perfil y YouTube' }),
      el('p', {}, 'Tu nombre: ', name, ' ', el('button', { className: 'primary', textContent: 'Guardar', onclick: () => { state.profile = name.value.trim(); $('#profileName').textContent = state.profile; save(); toast('Nombre guardado'); } })),
      el('p', { textContent: 'Para buscar en YouTube necesitas una clave gratuita: crea un proyecto en Google Cloud, activa "YouTube Data API v3" y crea una clave de API. Tiene un límite diario de búsquedas.' }),
      el('p', {}, el('a', { href: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', target: '_blank', textContent: 'Abrir Google Cloud' })),
      el('p', {}, input, ' ', el('button', { className: 'primary', textContent: 'Guardar', onclick: () => { state.ytKey = input.value.trim(); save(); toast('Clave guardada'); } })),
    ];
  } else if (openList()) nodes = openList().tracks.length ? rows(openList().tracks, openList()) : [note('Lista vacía. Añade canciones con "+ Lista".')];
  c.replaceChildren(...nodes);
  c.scrollTop = scroll;
}
function renderNav() {
  $('#lists').replaceChildren(...state.playlists.map((p, i) => el('button', { textContent: p.name, className: state.view === `list:${i}` ? 'on sub' : 'sub', onclick: () => go(`list:${i}`) })));
  document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === state.view));
}
function render() {
  renderNav();
  // No se redibuja la cabecera mientras se escribe en ella.
  if (!$('#header').contains(document.activeElement) || document.activeElement.tagName !== 'INPUT') renderHeader();
  if (!(state.view === 'settings' && $('#content').contains(document.activeElement))) renderContent();
}
function go(view) {
  state.view = view;
  state.group = null;
  $('#content').scrollTop = 0;
  document.activeElement?.blur();
  render();
}

paintIcons();
updatePlayButton();
document.querySelectorAll('[data-view]').forEach((b) => (b.onclick = () => go(b.dataset.view)));
$('#find').onsubmit = (e) => {
  e.preventDefault();
  state.query = e.target.querySelector('input').value;
  go('search');
  search();
};
for (const [button, target] of [['#toggleLibrary', '#libraryItems'], ['#toggleLists', '#listItems']])
  $(button).onclick = (e) => e.currentTarget.classList.toggle('closed', ($(target).hidden = !$(target).hidden));
$('#addList').onclick = () => {
  $('#listItems').hidden = false;
  $('#toggleLists').classList.remove('closed');
  $('#newList').hidden = false;
  $('#newList input').focus();
};
$('#newList').onsubmit = (e) => {
  e.preventDefault();
  const input = e.target.querySelector('input');
  const name = input.value.trim();
  if (!name) return;
  state.playlists.push({ name, tracks: [] });
  input.value = '';
  e.target.hidden = true;
  save(); go(`list:${state.playlists.length - 1}`);
};
$('#play').onclick = toggle;
$('#next').onclick = next;
$('#prev').onclick = prev;
for (const name of ['shuffle', 'repeat']) $(`#${name}`).onclick = (e) => e.currentTarget.classList.toggle('on', (state[name] = !state[name]));
$('#volume').oninput = (e) => {
  state.volume = Number(e.target.value);
  audio.volume = state.volume / 100;
  yt?.setVolume?.(state.volume);
};
$('#volume').onchange = save;
$('#seek').oninput = (e) => {
  const f = e.target.value / 1000;
  if (current()?.source === 'youtube') yt?.seekTo?.(f * yt.getDuration(), true);
  else if (isFinite(audio.duration)) audio.currentTime = f * audio.duration;
};
audio.onplay = audio.onpause = updatePlayButton;
audio.onplaying = () => (failures = 0);
audio.onended = ended;
audio.onerror = () => { if (audio.getAttribute('src')) failed(); };
setInterval(() => {
  const isYt = current()?.source === 'youtube';
  const pos = isYt ? yt?.getCurrentTime?.() || 0 : audio.currentTime;
  const dur = isYt ? yt?.getDuration?.() || 0 : audio.duration;
  $('#cur').textContent = time(pos);
  $('#dur').textContent = current()?.source === 'radio' ? 'directo' : time(dur);
  if (document.activeElement !== $('#seek')) $('#seek').value = isFinite(dur) && dur > 0 ? (pos / dur) * 1000 : 0;
}, 500);
$('#seek').onchange = (e) => e.target.blur();
window.pikafy.onControl((action) => {
  if (action === 'toggle') toggle();
  if (action === 'next') next();
  if (action === 'prev') prev();
  if (action === 'hidden' && current()?.source === 'youtube') yt?.pauseVideo?.();
});

(async () => {
  const data = await window.pikafy.load();
  for (const k of ['favorites', 'playlists', 'ytKey', 'volume', 'recent', 'profile', 'offsets', 'repo']) if (data[k] !== undefined) state[k] = data[k];
  $('#volume').value = state.volume;
  audio.volume = state.volume / 100;
  $('#profileName').textContent = state.profile;
  render();
  state.library = await window.pikafy.library();
  render();
  state.version = await window.pikafy.version();
  window.pikafy.ready();
  if (state.repo) window.pikafy.checkUpdate(state.repo, false).then((msg) => msg && toast(msg));
  loadHome();
})();
