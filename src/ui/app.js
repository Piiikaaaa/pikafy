const $ = (s) => document.querySelector(s);
const audio = new Audio();
const NAMES = { youtube: 'YouTube', radio: 'Radio', local: 'Mi música', people: 'Personas' };
const state = { view: 'home', liveYt: true, share: true, last: null, homeTab: 'all', expanded: '', libTab: 'lists', libQuery: '', libSort: 'recent', sync: null, seen: '', update: null, offered: '', recent: [], profile: '', avatar: '', following: [], plays: {}, cloud: null, remote: null, offsets: {}, myLyrics: {}, animate: true, version: '', home: {}, group: null, filter: 'all', query: '', results: {}, library: [], favorites: [], playlists: [], ytKey: '', volume: 80, queue: [], index: -1, shuffle: false, repeat: false };
let fsOpen = false;
const jam = { role: null, id: null, code: '', hostId: '', hostName: '', members: [], timer: null, last: null, lastPush: 0, curKey: '', memberAt: 0, seenAt: 0, lastAt: 0, syncing: false, busy: false, warned: false, startedAt: 0, paint: null, paintKey: '', fillKey: '' };
const jamGuard = () => { if (jam.role === 'guest' && !jam.syncing) { toast('Solo el anfitrión controla la reproducción de la Jam'); return true; } return false; };
let yt = null, ytReady = null, searchRun = 0, loadRun = 0, failures = 0, idle = false, searchedKey = '';

// Los textos remotos se insertan siempre como texto, nunca como HTML.
function el(tag, props = {}, ...kids) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
}
const key = (t) => `${t.source}:${t.id}`;
const current = () => state.queue[state.index];
const save = () => { window.pikafy.save(state); if (typeof queueSync === 'function') queueSync(); };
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
const ytCache = new Map(); // cada búsqueda gasta cuota de YouTube: se reutiliza
async function searchYouTube(q) {
  const cached = ytCache.get(q.trim().toLowerCase());
  if (cached) return cached;
  const link = youtubeId(q);
  if (link) return [{ source: 'youtube', id: link, title: 'Vídeo del enlace', artist: 'YouTube', art: `https://i.ytimg.com/vi/${link}/default.jpg` }];
  if (!q) return [];
  if (!state.ytKey) throw new Error('falta la clave gratuita (ver Ajustes). También puedes pegar un enlace.');
  const params = new URLSearchParams({ part: 'snippet', type: 'video', videoCategoryId: '10', videoEmbeddable: 'true', maxResults: 25, q, key: state.ytKey });
  const data = await json(`https://www.googleapis.com/youtube/v3/search?${params}`).catch((e) => {
    throw new Error(`YouTube rechazó la búsqueda (${e.message}). Revisa la clave o el límite diario.`);
  });
  const out = data.items.map((i) => ({ source: 'youtube', id: i.id.videoId, title: decode(i.snippet.title), artist: decode(i.snippet.channelTitle), art: i.snippet.thumbnails?.default?.url }));
  if (ytCache.size > 60) ytCache.delete(ytCache.keys().next().value);
  ytCache.set(q.trim().toLowerCase(), out);
  return out;
}
const searchLocal = async (q) => state.library.filter((t) => `${t.title} ${t.artist}`.toLowerCase().includes(q.toLowerCase())).slice(0, 100);
const SOURCES = { youtube: searchYouTube, radio: searchRadio, local: searchLocal, people: (q) => searchPeople(q) };

async function search() {
  const run = ++searchRun;
  const q = state.query.trim();
  searchedKey = `${state.query}|${state.filter}`;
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
        width: 340, height: 220, playerVars: { origin: location.origin, controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3, rel: 0, playsinline: 1, cc_load_policy: 0 },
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
  if (t.pending) return resolvePending(t); // canción importada: se busca en YouTube la primera vez que suena
  state.recent = [t, ...state.recent.filter((r) => key(r) !== key(t))].slice(0, 30);
  countPlay(t);
  idle = false;
  state.last = { queue: state.queue.slice(0, 200), index: state.index, ctx: state.ctx || null };
  save();
  if (typeof publishListening === 'function') publishListening(t);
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
      audio.src = t.source === 'local' ? `/local/${t.id}` : t.url;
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
  if (jam.role !== 'guest' && ++failures < 5 && state.index < state.queue.length - 1) { state.index++; start(); }
}
// ctx = { kind: 'list', name }: se reproduce esa lista. Si no, la cola se llena con canciones del mismo artista y relacionadas.
function playFrom(list, i, ctx) {
  const t = list[i];
  if (jam.role === 'guest' && !jam.syncing) return jamAddTracks(t ? [t] : []); // en una Jam, el invitado añade a la cola del anfitrión
  failures = 0;
  if (ctx?.kind === 'list' || !t || t.source !== 'youtube') { state.queue = [...list]; state.index = i; state.ctx = ctx || null; start(); return; }
  state.queue = [t]; state.index = 0; state.ctx = { kind: 'artist', name: t.artist };
  start();
  fillRelated(t, list);
}
// Canciones del mismo artista que ya conoces y, si hay clave de YouTube, las que salen al buscar al artista (cada búsqueda gasta cuota, así que se guarda en ytCache).
let fillRun = 0;
async function fillRelated(t, pool = []) {
  if (t.source !== 'youtube' || !t.artist || t.pending) return;
  const run = ++fillRun, artist = t.artist.trim().toLowerCase();
  const still = () => run === fillRun && current() && key(current()) === key(t);
  const seen = new Set([...state.queue.map(key), ...state.recent.slice(0, 12).map(key)]);
  const add = (list, max) => {
    let n = 0;
    for (const x of list) {
      if (n >= max || !x?.id || x.pending || x.source !== 'youtube' || seen.has(key(x))) continue;
      seen.add(key(x)); state.queue.push(x); n++;
    }
    return n;
  };
  const known = [...pool, ...state.favorites, ...state.playlists.flatMap((p) => p.tracks), ...state.recent].filter((x) => x.source === 'youtube' && x.artist?.trim().toLowerCase() === artist);
  add(known, 12);
  renderQueue();
  if (!state.ytKey) return;
  fillBusy = true; renderQueue();
  try {
    for (const q of [t.artist, `${t.artist} mejores canciones`]) {
      if (!still() || state.queue.length - state.index > 15) break;
      const res = await searchYouTube(q);
      if (!still()) break;
      // primero las del propio canal del artista, luego las demás
      add([...res.filter((x) => x.artist?.trim().toLowerCase() === artist), ...res], 20);
    }
  } catch { /* sin cuota o sin conexión: se queda con lo que hay */ }
  if (run === fillRun) { fillBusy = false; renderQueue(); }
}
let fillBusy = false;
function next() {
  if (jamGuard()) return;
  if (!state.queue.length) return;
  if (state.shuffle && state.queue.length > 1) {
    let i;
    do i = Math.floor(Math.random() * state.queue.length); while (i === state.index);
    state.index = i;
  } else state.index = (state.index + 1) % state.queue.length;
  start();
}
function prev() {
  if (jamGuard()) return;
  if (!state.queue.length) return;
  state.index = (state.index - 1 + state.queue.length) % state.queue.length;
  start();
}
function ended() {
  if (jam.role === 'guest') return; // el anfitrión decide cuándo cambia la canción
  if (state.repeat) return start();
  if (state.shuffle || state.index < state.queue.length - 1) next();
}
const isPlaying = () => (current()?.source === 'youtube' ? yt?.getPlayerState?.() === 1 : !audio.paused);
function toggle() {
  if (jamGuard()) return;
  const t = current();
  if (!t) return;
  if (idle) return start(); // canción recordada al abrir: aún no se ha cargado
  if (t.source === 'youtube') { if (isPlaying()) yt.pauseVideo(); else yt?.playVideo?.(); }
  else if (audio.paused) audio.play().catch(() => {});
  else audio.pause();
}
const updatePlayButton = () => { $('#play').replaceChildren(icon(isPlaying() ? 'pause' : 'play')); fsRefresh(); };
function showNow() {
  const t = current();
  $('#title').textContent = t?.title || '';
  $('#artist').textContent = t?.artist || '';
  $('#art').replaceChildren(t ? cover(t.art) : '');
  $('#art').classList.remove('swap'); void $('#art').offsetWidth; $('#art').classList.add('swap');
  $('#npTitle').textContent = t?.title || '';
  $('#npArtist').textContent = t?.artist || '';
  $('#np').hidden = !t;
  refreshAdd();
  updateFollow();
  fsRefresh(true);
  renderQueue();
}
// El botón + / ✓ de la barra y del panel muestran si la canción ya está en alguna lista.
function refreshAdd() {
  const t = current();
  for (const id of ['#addBtn', '#npAdd']) { $(id).hidden = !t; if (t) paintAddBtn($(id), t); }
}
const inAnyList = (t) => state.favorites.some((f) => key(f) === key(t)) || state.playlists.some((p) => p.tracks.some((x) => key(x) === key(t)));
function paintAddBtn(b, t) {
  const on = !!t && inAnyList(t);
  b.replaceChildren(icon(on ? 'checkc' : 'plusc'));
  b.classList.toggle('on', on);
  b.title = on ? 'Guardada en tus listas' : 'Añadir a una lista';
}
// Añade o quita la canción de una lista (p = null: "Canciones que te gustan").
function toggleIn(t, p) {
  const list = p ? p.tracks : state.favorites;
  const i = list.findIndex((x) => key(x) === key(t));
  if (i >= 0) list.splice(i, 1); else list.push({ ...t, addedAt: Date.now() });
  if (p) p.touched = Date.now();
  save();
  return i < 0;
}
let addAnchor = null;
function closeAddMenu() {
  if ($('#addMenu').hidden) return;
  $('#addMenu').hidden = true;
  addAnchor = null;
  renderLibrary();
  if (!$('#content').contains(document.activeElement)) renderContent();
}
function openAddMenu(t, anchor) {
  const m = $('#addMenu');
  if (!m.hidden && addAnchor === anchor) return closeAddMenu();
  addAnchor = anchor;
  const item = (label, node, p) => {
    const has = (p ? p.tracks : state.favorites).some((x) => key(x) === key(t));
    return el('button', { className: `addrow${has ? ' has' : ''}`, onclick: (e) => {
      e.stopPropagation();
      const added = toggleIn(t, p);
      toast(added ? `Añadida a ${label}` : `Quitada de ${label}`);
      paint(); paintAddBtn(anchor, t); refreshAdd();
      for (const b of [anchor, $('#addBtn'), $('#npAdd')]) { b.classList.add('pop'); setTimeout(() => b.classList.remove('pop'), 450); }
    } }, node, el('span', { className: 'nm', textContent: label }), has ? icon('check') : el('span'));
  };
  const paint = () => m.replaceChildren(
    el('div', { className: 'addhead', textContent: 'Añadir a' }),
    item('Canciones que te gustan', el('div', { className: 'cover liked' }, icon('heart')), null),
    ...state.playlists.map((p) => item(p.name, cover(p.cover || p.tracks.find((x) => x.art)?.art), p)),
    el('button', { className: 'addrow new', onclick: (e) => { e.stopPropagation(); closeAddMenu(); editPlaylist(null); } }, el('div', { className: 'cover' }, icon('plus')), el('span', { className: 'nm', textContent: 'Nueva lista' }), el('span')));
  paint();
  m.hidden = false;
  const r = anchor.getBoundingClientRect(), w = 270;
  m.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, r.left - 20))}px`;
  if (r.top > innerHeight / 2) { m.style.top = ''; m.style.bottom = `${innerHeight - r.top + 8}px`; }
  else { m.style.bottom = ''; m.style.top = `${r.bottom + 8}px`; }
}
const setVolume = (v) => {
  state.volume = v;
  $('#volume').value = v;
  audio.volume = v / 100;
  yt?.setVolume?.(v);
  $('#muteBtn').replaceChildren(icon(v === 0 ? 'mute' : 'volume'));
  fsRefresh();
};

/* ---------- Biblioteca, listas y perfil ---------- */
// Iconos propios de trazo, en una cuadrícula de 24x24.
const ICONS = {
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  trash: '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  unlock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.5-2"/>',
  userplus: '<circle cx="10" cy="8" r="3.5"/><path d="M3 20c0-4 3-6 7-6s7 2 7 6M19 6v6M16 9h6"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  jam: '<circle cx="9" cy="8" r="3"/><path d="M3 19c0-3 3-5 6-5s6 2 6 5M16 5a3 3 0 0 1 0 6M18 14c2 .8 3 2.4 3 5"/>',
  pin: '<path d="m15 4 5 5-3 1-3 3 1 4-2 2-3-5-5 5-1-1 5-5-5-3 2-2 4 1 3-3z"/>',
  compress: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
  heart: '<path class="fill" d="M12 20.5S3 15 3 9a4.5 4.5 0 0 1 9-1.5A4.5 4.5 0 0 1 21 9c0 6-9 11.5-9 11.5z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  lyrics: '<path d="m11 7.6-6 8.2a1 1 0 0 0 .1 1.3l.8.8a1 1 0 0 0 1.3.1L15.1 12"/><path d="M16.5 21.2C15.5 20.5 14.4 20 13 20c-2.1 0-3.9 2.4-6 2-2.1-.4-2.8-3.4-1.5-4.500"/><circle cx="16" cy="7" r="5"/>',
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
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>',
  shuffle: '<path d="M3 7h4l9 10h5M3 17h4l9-10h5M18 4l3 3-3 3M18 14l3 3-3 3"/>',
  repeat: '<path d="M4 12V9a2 2 0 0 1 2-2h14M17 4l3 3-3 3M20 12v3a2 2 0 0 1-2 2H4M7 20l-3-3 3-3"/>',
  prev: '<path class="fill" d="M12 6v12l-9-6zM21 6v12l-9-6z"/>',
  next: '<path class="fill" d="M3 6l9 6-9 6zM12 6l9 6-9 6z"/>',
  play: '<path class="fill" d="M7.500 5v14l10.500-7z"/>',
  pause: '<path class="fill" d="M6 5h4v14H6zM14 5h4v14h-4z"/>',
  volume: '<path class="fill" d="M3 9h4l5-4v14l-5-4H3z"/><path d="M16 9a4 4 0 0 1 0 6"/>',
  queue: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  fwd: '<path d="m9 5 7 7-7 7"/>',
  friends: '<circle cx="12" cy="8" r="3"/><path d="M6.500 20a5.500 5.500 0 0 1 11 0"/><circle cx="4.500" cy="10" r="2"/><path d="M1 19a3.500 3.500 0 0 1 4-3.400"/><circle cx="19.500" cy="10" r="2"/><path d="M23 19a3.500 3.500 0 0 0-4-3.400"/>',
  plusc: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
  checkc: '<circle class="fill" cx="12" cy="12" r="10" stroke="none"/><path d="m7.500 12.500 3 3 6-6.500" stroke="#000" stroke-width="2.200"/>',
  check: '<path d="m5 12.500 4.500 4.500L19 7"/>',
  mute: '<path class="fill" d="M3 9h4l5-4v14l-5-4H3z"/><path d="m16 9 5 6M21 9l-5 6"/>',
  full: '<path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"/>',
  sort: '<path d="M4 6h16M4 12h16M4 18h10"/>',
};
function icon(name) {
  const span = el('span', { className: 'icon' });
  span.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[name]}</svg>`;
  return span;
}
const paintIcons = () => document.querySelectorAll('[data-icon]').forEach((n) => n.prepend(icon(n.dataset.icon)));

// Las miniaturas 'mqdefault' de YouTube son 16:9 sin bandas negras: al recortar en cuadrado llenan toda la portada.
const thumb = (art) => art.replace(/\/(?:default|hqdefault)\.jpg/, '/mqdefault.jpg');
function cover(art, ic = 'note') {
  const box = el('div', { className: 'cover' }, icon(ic));
  if (art) box.append(el('img', { src: thumb(art), alt: '', onerror() { this.remove(); } }));
  return box;
}

const card = (title, subtitle, art, onclick) =>
  el('button', { className: 'card', onclick }, el('div', { className: 'artbox' }, cover(art), el('span', { className: 'fab' }, icon('play'))), el('strong', { textContent: title }), el('span', { textContent: subtitle }));
// Carrusel como el de Spotify: 5 tarjetas si hay mucho ancho y 4 si no; la flecha avanza una página.
function carousel(...cards) {
  const track = el('div', { className: 'ctrack' }, ...cards);
  const prev = el('button', { className: 'cnav prev', title: 'Anterior', hidden: true, onclick: () => track.scrollBy({ left: -(track.clientWidth + 8), behavior: 'smooth' }) }, icon('back'));
  const next = el('button', { className: 'cnav next', title: 'Siguiente', onclick: () => track.scrollBy({ left: track.clientWidth + 8, behavior: 'smooth' }) }, icon('fwd'));
  const upd = () => {
    prev.hidden = track.scrollLeft < 4;
    next.hidden = track.scrollLeft + track.clientWidth >= track.scrollWidth - 4;
  };
  track.addEventListener('scroll', upd, { passive: true });
  new ResizeObserver(upd).observe(track);
  return el('div', { className: 'carousel' }, track, prev, next);
}
const trackCards = (list, wrap) => {
  const cards = list.map((t, i) => card(t.title, t.artist, t.art, () => playFrom(list, i)));
  return wrap ? el('div', { className: 'cards wrap' }, ...cards) : carousel(...cards);
};
async function loadHome() {
  await Promise.all([['radio', searchRadio]].map(async ([k, fn]) => {
    try { state.home[k] = await fn(''); } catch { state.home[k] = []; }
    if (state.view === 'home') renderContent();
  }));
}
const note = (text) => el('p', { textContent: text });
const owner = () => (online() && state.profile ? state.profile : 'Tú');
const openList = () => (state.view.startsWith('list:') ? state.playlists[Number(state.view.split(':')[1])] : null);
function searchFor(q) {
  state.query = q;
  $('#find input').value = q;
  go('search');
  search();
}

// Audius ya no está en la app: se quitan sus canciones guardadas.
function purgeAudius() {
  let n = 0;
  const strip = (list) => { const keep = list.filter((t) => t.source !== 'audius'); n += list.length - keep.length; return keep; };
  state.favorites = strip(state.favorites);
  state.recent = strip(state.recent);
  for (const p of state.playlists) p.tracks = strip(p.tracks);
  if (state.last) {
    const cur = state.last.queue[state.last.index];
    state.last.queue = state.last.queue.filter((t) => t.source !== 'audius');
    state.last.index = Math.max(state.last.queue.findIndex((t) => cur && key(t) === key(cur)), 0);
    if (!state.last.queue.length) state.last = null;
  }
  return n;
}

/* Buscador en vivo: resultados mientras escribes, como en Spotify */
const radioCache = new Map();
let sugRun = 0, sugTimer = 0, sugSel = -1;
const sug = { q: '', local: [], yt: [], radio: [], people: [], pending: false };
const hideSuggest = () => { $('#suggest').hidden = true; sugSel = -1; };
function localMatches(q) {
  const low = q.toLowerCase();
  const has = (...s) => s.join(' ').toLowerCase().includes(low);
  const out = [];
  state.playlists.forEach((p, i) => { if (has(p.name)) out.push({ kind: 'list', title: p.name, sub: `Lista • ${owner()}`, art: p.cover || p.tracks.find((t) => t.art)?.art, pick: () => go(`list:${i}`) }); });
  for (const f of state.following) if (has(f.name)) out.push({ kind: 'artist', title: f.name, sub: 'Artista', art: f.art, pick: () => searchFor(f.name) });
  const seen = new Set();
  for (const t of [...state.library, ...state.favorites, ...state.recent]) {
    if (out.length >= 8 || seen.has(key(t)) || !has(t.title, t.artist)) continue;
    seen.add(key(t));
    out.push({ kind: 'track', track: t, title: t.title, sub: `Canción • ${t.artist}`, art: t.art });
  }
  return out;
}
function paintSuggest() {
  const box = $('#suggest');
  if (!sug.q) return hideSuggest();
  const rows = [{ kind: 'all', title: `Buscar “${sug.q}”`, sub: 'Ver todos los resultados', pick: () => { $('#find').requestSubmit(); } }];
  rows.push(...sug.local);
  const mapTracks = (list, label) => list.map((t, i) => ({ kind: 'track', track: t, list, i, title: t.title, sub: `${label} • ${t.artist}`, art: t.art }));
  rows.push(...mapTracks(sug.yt, 'Canción'), ...mapTracks(sug.radio, 'Radio'));
  for (const p of sug.people) rows.push({ kind: 'artist', title: p.name, sub: 'Perfil', art: p.avatar, pick: () => go(`user:${p.id}`) });
  box.replaceChildren(...rows.map((r) => {
    const row = el('div', { className: `sugrow${r.kind === 'artist' ? ' round' : ''}`, tabIndex: -1, onclick: () => {
      hideSuggest();
      if (r.kind === 'track') playFrom(r.list || [r.track], r.i || 0); else r.pick();
    } },
    r.kind === 'all' ? el('div', { className: 'cover' }, icon('search')) : cover(r.art, r.kind === 'artist' ? 'user' : 'note'),
    el('div', { className: 'sugtext' }, el('strong', { textContent: r.title }), el('span', { textContent: r.sub })));
    if (r.kind === 'track') {
      const add = el('button', { type: 'button', className: 'addbtn', onclick: (e) => { e.stopPropagation(); openAddMenu(r.track, add); } });
      paintAddBtn(add, r.track);
      row.append(add);
    }
    return row;
  }), ...(sug.pending ? [el('p', { className: 'sugnote', textContent: 'Buscando…' })] : []));
  box.hidden = false;
  const rowsNow = [...box.querySelectorAll('.sugrow')];
  if (sugSel >= rowsNow.length) sugSel = -1;
  rowsNow[sugSel]?.classList.add('sel');
}
async function liveSearch(q) {
  const run = ++sugRun;
  sug.q = q; sug.local = q.length >= 1 ? localMatches(q) : []; sug.yt = []; sug.radio = []; sug.people = []; sug.pending = false;
  if (!q) return hideSuggest();
  const cachedYt = ytCache.get(q.toLowerCase());
  if (cachedYt) sug.yt = cachedYt.slice(0, 6);
  sugSel = -1;
  paintSuggest();
  if (q.length < 3) return;
  // Cada fuente se enseña en cuanto llega, sin esperar a las demás.
  const arrive = (apply) => (r) => { if (run !== sugRun) return; apply(r); paintSuggest(); };
  const jobs = [];
  if (state.liveYt !== false && state.ytKey && !cachedYt) jobs.push(searchYouTube(q).then(arrive((r) => { sug.yt = r.slice(0, 6); })));
  const low = q.toLowerCase();
  jobs.push((radioCache.has(low) ? Promise.resolve(radioCache.get(low)) : searchRadio(q).then((r) => { radioCache.set(low, r); return r; })).then(arrive((r) => { sug.radio = r.slice(0, 3); })));
  if (online()) jobs.push(searchPeople(q).then(arrive((r) => { sug.people = r.slice(0, 3); })));
  sug.pending = true;
  paintSuggest();
  await Promise.allSettled(jobs);
  if (run !== sugRun) return;
  sug.pending = false;
  paintSuggest();
}
$('#find input').oninput = (e) => {
  clearTimeout(sugTimer);
  const q = e.target.value.trim();
  if (!q) { sugRun++; return hideSuggest(); }
  // Lo guardado aparece al instante; las búsquedas en internet esperan a que dejes de escribir.
  sug.q = q; sug.local = localMatches(q); sug.yt = ytCache.get(q.toLowerCase())?.slice(0, 6) || []; sug.radio = []; sug.people = []; sug.pending = false;
  sugSel = -1;
  paintSuggest();
  sugTimer = setTimeout(() => liveSearch(q), 550);
};
$('#find input').onfocus = (e) => { if (e.target.value.trim() && sug.q === e.target.value.trim()) paintSuggest(); };
$('#find input').onkeydown = (e) => {
  const rows = [...document.querySelectorAll('#suggest .sugrow')];
  if (e.key === 'Escape') hideSuggest();
  else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && rows.length && !$('#suggest').hidden) {
    e.preventDefault();
    sugSel = (sugSel + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
    rows.forEach((r, i) => r.classList.toggle('sel', i === sugSel));
    rows[sugSel].scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter' && sugSel > 0 && rows[sugSel]) { e.preventDefault(); rows[sugSel].click(); }
};

/* Reproducciones del mes (solo en este equipo) */
const artistName = (t) => (t.artist || '').replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').trim();
const monthKey = () => new Date().toISOString().slice(0, 7);
function countPlay(t) {
  const name = t.source === 'radio' ? '' : artistName(t);
  if (!name) return;
  const month = (state.plays[monthKey()] ||= {});
  const a = (month[name] ||= { n: 0, art: '' });
  a.n++;
  if (t.art && !a.art && !t.art.startsWith('data:')) a.art = t.art;
  for (const k of Object.keys(state.plays).sort().slice(0, -12)) delete state.plays[k];
}
const topArtists = () => Object.entries(state.plays[monthKey()] || {}).sort((x, y) => y[1].n - x[1].n).slice(0, 10);

/* Artistas seguidos */
const isFollowing = (name) => state.following.some((f) => f.name === name);
function toggleFollow(name, art) {
  if (!online()) return accountDialog('signin');
  state.following = isFollowing(name) ? state.following.filter((f) => f.name !== name) : [...state.following, { name, art: art || '' }];
  save();
  updateFollow();
  if (state.view === 'profile') renderContent();
}
function updateFollow() {
  const t = current();
  const name = online() && t && t.source !== 'radio' ? artistName(t) : '';
  $('#follow').hidden = !name;
  $('#follow').textContent = name && isFollowing(name) ? 'Siguiendo' : 'Seguir';
}
const followButton = (name, art) => el('button', { className: 'chip follow', textContent: isFollowing(name) ? 'Siguiendo' : 'Seguir', onclick: () => toggleFollow(name, art) });
const artistCard = (name, art, sub) => el('div', { className: 'card artist' },
  el('button', { className: 'plain', onclick: () => searchFor(name) }, cover(art, 'user'), el('strong', { textContent: name }), el('span', { textContent: sub })),
  followButton(name, art));

/* Actualizaciones: aviso, botón rápido y novedades */
const notesList = (notes) => el('ul', { className: 'notes' }, ...notes.map((n) => el('li', { textContent: n })));
function setUpdate(u) {
  if (state.update?.version === u.version) return;
  state.update = u;
  paintUpdateBtn();
  // Una vez por versión y por sesión, en cuanto no haya otra ventana abierta.
  if (state.offered !== u.version && $('#modal').hidden) { state.offered = u.version; showUpdate(); }
}
function paintUpdateBtn() {
  const b = $('#updateBtn');
  b.hidden = !state.update;
  if (!state.update) return;
  b.title = `Pikafy ${state.update.version} disponible`;
  b.replaceChildren(icon('download'), el('span', { textContent: 'Actualizar' }));
}
function showUpdate() {
  const u = state.update;
  if (!u) return;
  const later = el('button', { className: 'chip', textContent: 'Actualizar más tarde' });
  const now = el('button', { className: 'primary', textContent: 'Instalar actualización' });
  const close = modal('Hay una versión nueva de Pikafy',
    el('p', { className: 'ver', textContent: `Versión ${u.version} disponible (tienes la ${state.version}).` }),
    u.notes.length ? notesList(u.notes) : el('p', { textContent: 'Incluye mejoras y correcciones.' }),
    el('p', { className: 'ver', textContent: 'Al instalarla, Pikafy se reiniciará solo.' }),
    el('div', { className: 'buttons' }, later, now));
  later.onclick = close;
  now.onclick = async () => {
    now.disabled = later.disabled = true;
    now.textContent = 'Instalando…';
    const err = await window.pikafy.installUpdate();
    if (err) { toast(err); now.disabled = later.disabled = false; now.textContent = 'Instalar actualización'; }
  };
}
$('#updateBtn').onclick = showUpdate;
// Tras actualizar, enseña qué ha cambiado (una sola vez por versión).
async function whatsNew() {
  const info = await window.pikafy.versionInfo();
  if (state.seen === info.version || !$('#modal').hidden) return;
  state.seen = info.version;
  window.pikafy.save(state);
  if (!info.notes.length) return;
  const ok = el('button', { className: 'primary', textContent: 'Entendido' });
  const close = modal(`Novedades de Pikafy ${info.version}`, el('p', { className: 'ver', textContent: 'Esto es lo que ha cambiado:' }), notesList(info.notes), el('div', { className: 'buttons' }, ok));
  ok.onclick = close;
}

/* Imágenes y ventanas */
function pickImage(done) {
  const input = el('input', { type: 'file', accept: 'image/*', hidden: true });
  input.onchange = async () => {
    const file = input.files[0];
    input.remove();
    if (!file) return;
    try {
      const bmp = await createImageBitmap(file);
      const side = Math.min(bmp.width, bmp.height), size = 360;
      const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
      canvas.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, size, size);
      done(canvas.toDataURL('image/jpeg', 0.8));
    } catch { toast('No se pudo leer esa imagen.'); }
  };
  document.body.append(input);
  input.click();
}
function modal(title, ...body) {
  const close = () => { $('#modal').hidden = true; $('#modal').replaceChildren(); };
  $('#modal').replaceChildren(el('div', { className: 'dialog' }, el('h2', { textContent: title }), ...body));
  $('#modal').hidden = false;
  $('#modal').onmousedown = (e) => { if (e.target.id === 'modal') close(); };
  return close;
}

/* ---------- Menú contextual (clic derecho), como en Spotify ---------- */
function closeMenu() { document.querySelector('.ctxmenu:not(.sub)')?.remove(); }
// items: { label, icon, hint, disabled, danger, run, sub: [items] } o '-' para una línea separadora
function openMenu(x, y, items) {
  closeMenu();
  const build = (list, sub) => {
    const menu = el('div', { className: `ctxmenu${sub ? ' sub' : ''}`, role: 'menu' });
    for (const it of list.filter(Boolean)) {
      if (it === '-') { menu.append(el('div', { className: 'sep' })); continue; }
      const row = el('button', { className: `ctxitem${it.danger ? ' danger' : ''}`, disabled: !!it.disabled, role: 'menuitem' },
        it.icon ? icon(it.icon) : el('span', { className: 'ico' }),
        el('span', { className: 'lbl', textContent: it.label }),
        it.hint ? el('kbd', { textContent: it.hint }) : '',
        it.sub ? el('span', { className: 'arrow', textContent: '›' }) : '');
      if (it.sub) {
        const wrap = el('div', { className: 'ctxwrap' }, row, build(it.sub, true));
        wrap.onmouseenter = () => {
          const s = wrap.querySelector('.ctxmenu.sub'), r = wrap.getBoundingClientRect();
          s.style.top = '-6px'; s.style.left = '100%'; s.style.right = '';
          const w = s.offsetWidth || 240;
          if (r.right + w > innerWidth - 8) { s.style.left = 'auto'; s.style.right = '100%'; }
          s.style.maxHeight = `${innerHeight - 24}px`;
          const b = s.getBoundingClientRect().bottom;
          if (b > innerHeight - 8) s.style.top = `${-6 - (b - innerHeight + 8)}px`;
        };
        menu.append(wrap);
      } else {
        row.onclick = (e) => { e.stopPropagation(); closeMenu(); it.run?.(); };
        menu.append(row);
      }
    }
    return menu;
  };
  const menu = build(items, false);
  menu.style.left = '0px'; menu.style.top = '0px'; menu.style.visibility = 'hidden';
  document.body.append(menu);
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - w - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - h - 8))}px`;
  menu.style.visibility = '';
  openMenu.at = performance.now();
  return menu;
}
const askMenu = (e, items) => { e.preventDefault(); e.stopPropagation(); openMenu(e.clientX, e.clientY, items); };
// Pregunta de confirmación (por ejemplo, para borrar una lista).
function confirmDialog(title, text, okLabel, run) {
  const close = modal(title, el('p', { textContent: text }), el('div', { className: 'buttons' },
    el('button', { className: 'chip', textContent: 'Cancelar', onclick: () => close() }),
    el('button', { className: 'primary save', textContent: okLabel, onclick: () => { close(); run(); } })));
  return close;
}
// Añade canciones al final de la cola (si no suena nada, empieza a reproducirlas).
function queueAdd(list, name) {
  const tracks = list.filter(Boolean).map((t) => ({ ...t }));
  if (!tracks.length) return toast('No hay canciones que añadir');
  if (jam.role === 'guest') return jamAddTracks(tracks);
  if (jam.role === 'host') for (const t of tracks) t.by = jam.hostName;
  if (!current()) return playFrom(tracks, 0, { kind: 'list', name: name || 'Cola' });
  state.queue.push(...tracks);
  renderQueue();
  toast(tracks.length === 1 ? 'Añadida a la cola' : `${tracks.length} canciones añadidas a la cola`);
}
// Las canciones de una lista que aún no están en otra.
function addAllTo(tracks, p) {
  const list = p ? p.tracks : state.favorites;
  let n = 0;
  for (const t of tracks) if (!list.some((x) => key(x) === key(t))) { list.push({ ...t, addedAt: Date.now() }); n++; }
  if (p) p.touched = Date.now();
  save(); render();
  toast(n ? `${n} canciones añadidas a «${p ? p.name : 'Canciones que te gustan'}»` : 'Ya estaban todas en esa lista');
}
const listTargets = (skip) => [{ label: 'Canciones que te gustan', icon: 'heart', target: null }, ...state.playlists.filter((p) => p !== skip).map((p) => ({ label: p.name, icon: 'playlist', target: p }))];
function removePlaylist(p) {
  const guest = p.collab && p.collab.owner !== state.cloud?.uid;
  const text = guest ? `Dejarás de colaborar en «${p.name}» y desaparecerá de tu biblioteca. Los demás la conservan.`
    : p.collab ? `Se eliminará «${p.name}» para ti y para todos sus colaboradores. Esta acción no se puede deshacer.`
    : `Se eliminará «${p.name}» de Tu biblioteca. Esta acción no se puede deshacer.`;
  confirmDialog(guest ? '¿Abandonar la lista?' : '¿Eliminar de Tu biblioteca?', text, guest ? 'Abandonar' : 'Eliminar', async () => {
    if (p.collab) { try { await leaveCollab(p); } catch (e) { return toast(`No se pudo: ${e.message}`); } }
    const i = state.playlists.indexOf(p);
    if (i >= 0) state.playlists.splice(i, 1);
    save(); go('home'); renderLibrary();
  });
}
// Menú de una lista: p = lista propia; view = 'favorites' | 'local' | 'list:N'
function listMenu(view) {
  const p = view.startsWith('list:') ? state.playlists[Number(view.slice(5))] : null;
  const tracks = p ? p.tracks : view === 'favorites' ? state.favorites : view === 'local' ? state.library : [];
  const name = p ? p.name : view === 'favorites' ? 'Canciones que te gustan' : 'Mi música';
  const items = [
    { label: 'Reproducir', icon: 'play', disabled: !tracks.length, run: () => playFrom(tracks, 0, { kind: 'list', name }) },
    { label: 'Añadir a la cola', icon: 'queue', hint: 'Q', disabled: !tracks.length, run: () => queueAdd(tracks, name) },
    '-',
  ];
  if (p) items.push({ label: 'Editar datos', icon: 'edit', run: () => editPlaylist(p) }, { label: p.collab && p.collab.owner !== state.cloud?.uid ? 'Abandonar lista' : 'Eliminar', icon: 'trash', run: () => removePlaylist(p) }, '-');
  items.push({ label: 'Crear lista', icon: 'plus', run: () => editPlaylist(null) }, { label: 'Importar lista…', icon: 'download', run: () => importDialog() }, '-');
  if (p) {
    items.push(
      p.collab ? null : { label: p.public !== false ? 'Hacer privada' : 'Hacer pública', icon: p.public !== false ? 'lock' : 'unlock', run: () => { p.public = p.public === false; save(); render(); toast(p.public ? 'Ahora es pública: la verán tus amigos' : 'Ahora es privada'); } },
      { label: 'Añadir a otra lista', icon: 'playlist', disabled: !tracks.length, sub: listTargets(p).map((x) => ({ label: x.label, icon: x.icon, run: () => addAllTo(tracks, x.target) })) },
      { label: p.pinned ? 'Dejar de fijar' : 'Fijar lista', icon: 'pin', run: () => { p.pinned = !p.pinned; save(); renderLibrary(); } },
      isCollabOwner(p) ? { label: 'Invitar a colaboradores', icon: 'userplus', run: () => inviteDialog(p) } : null,
    );
  } else items.push({ label: 'Añadir a una lista', icon: 'playlist', disabled: !tracks.length, sub: listTargets(null).filter((x) => x.target || view !== 'favorites').map((x) => ({ label: x.label, icon: x.icon, run: () => addAllTo(tracks, x.target) })) });
  items.push('-', { label: 'Compartir', icon: 'link', disabled: !shareableCount(tracks), sub: [{ label: 'Copiar código de la lista', icon: 'link', run: () => copyCode(name, p?.desc, tracks) }] });
  return items;
}
const shareableCount = (tracks) => tracks.filter((t) => t.source !== 'local').length;

/* ---------- Cambiar el enlace o la canción de una pista mal cargada ---------- */
function swapTrack(old, nw) {
  const oldKey = key(old), newKey = `youtube:${nw.id}`;
  const was = current() && key(current()) === oldKey;
  const fix = (list) => {
    for (let i = list.length - 1; i >= 0; i--) {
      if (key(list[i]) !== oldKey) continue;
      if (list.some((x, j) => j !== i && key(x) === newKey)) { list.splice(i, 1); if (list === state.queue && state.index >= i) state.index--; continue; }
      const { pending, by, ...rest } = list[i];
      list[i] = { ...rest, ...(by ? { by } : {}), source: 'youtube', id: nw.id, title: nw.title, artist: nw.artist, art: nw.art };
    }
  };
  [state.favorites, state.recent, state.queue, ...state.playlists.map((p) => p.tracks)].forEach(fix);
  state.playlists.forEach((p) => { if (p.tracks.some((t) => key(t) === newKey)) p.touched = Date.now(); });
  save(); render(); renderQueue();
  if (was) start();
}
function swapDialog(t) {
  const link = el('input', { placeholder: 'Pega un enlace de YouTube o el ID del vídeo', maxLength: 200 });
  const q = el('input', { value: `${t.artist} ${t.title}`.trim().slice(0, 100), placeholder: 'Busca otra versión', maxLength: 100 });
  const out = el('div', { className: 'addresults' }, note('Pulsa Buscar para ver otras versiones.'));
  const done = (nw) => { close(); swapTrack(t, nw); toast('Canción cambiada en todas tus listas'); };
  const useLink = () => {
    const raw = link.value.trim(), id = youtubeId(raw) || (/^[\w-]{11}$/.test(raw) ? raw : '');
    if (!id || !/^[\w-]{11}$/.test(id)) return toast('Ese enlace de YouTube no es válido');
    done({ id, title: t.title, artist: t.artist, art: `https://i.ytimg.com/vi/${id}/mqdefault.jpg` });
  };
  const doSearch = async () => {
    const text = q.value.trim();
    if (!text) return;
    out.replaceChildren(note('Buscando…'));
    try {
      const res = (await searchYouTube(text)).filter((x) => /^[\w-]{11}$/.test(x.id)).slice(0, 15);
      out.replaceChildren(...(res.length ? res.map((x) => el('button', { className: 'addrow', onclick: () => done({ id: x.id, title: x.title, artist: x.artist, art: x.art || `https://i.ytimg.com/vi/${x.id}/mqdefault.jpg` }) },
        x.art ? el('img', { src: thumb(x.art), alt: '' }) : el('div', { className: 'noimg' }), el('div', { className: 'text' }, el('strong', { textContent: x.title }), el('span', { textContent: x.artist })), el('span', { className: 'chip', textContent: 'Usar' }))) : [note('Sin resultados.')]));
    } catch (e) { out.replaceChildren(note(e.message)); }
  };
  link.onkeydown = (e) => { if (e.key === 'Enter') useLink(); };
  q.onkeydown = (e) => { if (e.key === 'Enter') doSearch(); };
  const close = sheet('Cambiar canción',
    el('div', { className: 'swaphead' }, t.art ? el('img', { src: thumb(t.art), alt: '' }) : el('div', { className: 'noimg' }), el('div', { className: 'text' }, el('strong', { textContent: t.title }), el('span', { textContent: t.artist }), el('small', { textContent: t.pending ? 'Aún sin buscar en YouTube' : `youtube.com/watch?v=${t.id}` }))),
    el('div', { className: 'swapsec' }, el('h3', { textContent: 'Usar otro enlace' }), el('div', { className: 'swapform' }, link, el('button', { className: 'chip', textContent: 'Usar enlace', onclick: useLink }))),
    el('div', { className: 'swapsec' }, el('h3', { textContent: 'Buscar otra versión' }), el('div', { className: 'swapform' }, q, el('button', { className: 'chip', textContent: 'Buscar', onclick: doSearch })), out));
  link.focus();
}
// Menú de una canción.
function trackMenu(t, list, i, playlist) {
  const has = (p) => (p ? p.tracks : state.favorites).some((x) => key(x) === key(t));
  const ctx = playlist ? { kind: 'list', name: playlist.name } : undefined;
  return [
    { label: 'Reproducir', icon: 'play', run: () => playFrom(list, i, ctx) },
    { label: 'Añadir a la cola', icon: 'queue', hint: 'Q', run: () => queueAdd([t]) },
    '-',
    { label: 'Añadir a una lista', icon: 'playlist', sub: listTargets(null).map((x) => ({ label: x.label, icon: x.icon, hint: has(x.target) ? '✓' : '', run: () => { toggleIn(t, x.target); render(); renderLibrary(); } })) },
    playlist ? { label: 'Quitar de esta lista', icon: 'trash', run: () => { const j = playlist.tracks.indexOf(t); if (j >= 0) playlist.tracks.splice(j, 1); save(); render(); } } : null,
    t.source === 'youtube' ? { label: 'Cambiar canción o enlace…', icon: 'edit', run: () => swapDialog(t) } : null,
    t.artist ? '-' : null,
    t.artist ? { label: 'Ver artista', icon: 'user', run: () => searchFor(t.artist) } : null,
  ];
}

function picker(draft, field, round) {
  const pic = el('button', { type: 'button', className: `picture${round ? ' round' : ''}`, title: 'Elegir imagen', onclick: () => pickImage((url) => { draft[field] = url; paint(); }) });
  const paint = () => pic.replaceChildren(cover(draft[field], round ? 'user' : 'note'), el('span', { className: 'cap', textContent: 'Elegir foto' }));
  paint();
  return pic;
}
// Ventana de edición al estilo Spotify: título y ✕ arriba a la derecha.
function sheet(title, ...body) {
  const close = () => { $('#modal').hidden = true; $('#modal').replaceChildren(); document.removeEventListener('keydown', esc, true); };
  const esc = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', esc, true);
  $('#modal').replaceChildren(el('div', { className: 'dialog sheet' },
    el('div', { className: 'sheethead' }, el('h2', { textContent: title }), el('button', { className: 'iconbtn closex', title: 'Cerrar', onclick: close }, '✕')), ...body));
  $('#modal').hidden = false;
  $('#modal').onmousedown = (e) => { if (e.target.id === 'modal') close(); };
  return close;
}
function editPlaylist(p) {
  const draft = { cover: p?.cover || '', public: p ? p.public !== false : true };
  const name = el('input', { value: p?.name || '', placeholder: 'Mi lista', maxLength: 80 });
  const desc = el('textarea', { rows: 4, maxLength: 300, placeholder: 'Añade una descripción opcional', value: p?.desc || '' });
  const pic = el('div', { className: 'picture editcover' });
  const dots = el('button', { type: 'button', className: 'dots', title: 'Más opciones', onclick: (e) => {
    e.stopPropagation();
    const r = dots.getBoundingClientRect();
    openMenu(r.left, r.bottom + 4, [
      { label: 'Elegir foto', icon: 'edit', run: () => pickImage((url) => { draft.cover = url; paint(); }) },
      draft.cover ? { label: 'Quitar foto', icon: 'trash', run: () => { draft.cover = ''; paint(); } } : null]);
  } }, '···');
  const paint = () => pic.replaceChildren(cover(draft.cover, 'note'), el('button', { type: 'button', className: 'choose', onclick: () => pickImage((url) => { draft.cover = url; paint(); }) }, el('span', { textContent: 'Elige una foto' })), dots);
  paint();
  const priv = el('button', { type: 'button', className: 'outline', onclick: () => { draft.public = !draft.public; paintPriv(); } });
  const paintPriv = () => priv.replaceChildren(icon(draft.public ? 'lock' : 'unlock'), el('span', { textContent: draft.public ? 'Hacer privada' : 'Hacer pública' }));
  paintPriv();
  priv.hidden = !!p?.collab;
  const done = () => {
    const title = name.value.trim();
    if (!title) return name.focus();
    const data = { name: title, desc: desc.value.trim(), cover: draft.cover, public: p?.collab ? false : draft.public };
    if (p) Object.assign(p, data); else { p = { ...data, id: crypto.randomUUID(), tracks: [] }; state.playlists.push(p); }
    save(); close();
    go(`list:${state.playlists.indexOf(p)}`);
  };
  const close = sheet(p ? 'Editar información' : 'Crear lista',
    el('div', { className: 'sheetgrid' }, pic, name, desc,
      el('div', { className: 'sheetfoot' }, priv, el('button', { className: 'primary save', textContent: 'Guardar', onclick: done }))),
    el('p', { className: 'legal', textContent: p ? 'La imagen que elijas se guarda en tu cuenta y la verán tus amigos si la lista es pública. Asegúrate de tener derecho a usarla.' : 'Podrás cambiar el nombre, la imagen y la privacidad cuando quieras.' }));
  name.focus();
}
function editProfile() {
  if (!online()) return accountDialog('signin');
  const draft = { avatar: state.avatar };
  const name = el('input', { value: state.profile, maxLength: 40, placeholder: 'Tu nombre' });
  const close = modal('Editar perfil',
    el('div', { className: 'grid' }, picker(draft, 'avatar', true), el('div', { className: 'fields' }, name)),
    el('div', { className: 'buttons' }, el('button', { className: 'chip', textContent: 'Cancelar', onclick: () => close() }), el('button', { className: 'primary', textContent: 'Guardar', onclick: () => {
      state.profile = name.value.trim();
      state.avatar = draft.avatar;
      save(); close(); render();
      if (online()) pushProfile().then(() => save(), (e) => toast(e.message));
    } })));
  name.focus();
}

const when = (ts) => {
  if (!ts) return '';
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 60) return `hace ${Math.max(m, 1)} min`;
  if (m < 1440) return `hace ${Math.round(m / 60)} h`;
  return new Date(ts).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }).replace('.', '');
};
function trackRow(t, list, i, playlist, ctx) {
  const playing = current() && key(current()) === key(t);
  const art = t.art ? el('img', { src: thumb(t.art), alt: '', onerror() { this.replaceWith(el('div', { className: 'noimg' })); } }) : el('div', { className: 'noimg' });
  const add = el('button', { className: 'addbtn rowadd', onclick: (e) => { e.stopPropagation(); openAddMenu(t, add); } });
  paintAddBtn(add, t);
  const play = () => playFrom(list, i, ctx);
  const row = el('div', { className: `row${playing ? ' playing' : ''}`, ondblclick: play, oncontextmenu: (e) => askMenu(e, trackMenu(t, list, i, playlist)) },
    el('button', { className: 'num', title: 'Reproducir', onclick: play }, el('span', { className: 'n', textContent: String(i + 1) }), icon('play')),
    art,
    el('button', { className: 'text', onclick: play }, el('strong', { textContent: t.title }), el('span', { textContent: t.artist })),
    el('span', { className: 'tag', textContent: NAMES[t.source] }),
    el('span', { className: 'date', textContent: when(t.addedAt) }),
    add,
    playlist ? el('button', { className: 'rm', title: 'Quitar de esta lista', onclick: () => { const j = playlist.tracks.indexOf(t); if (j >= 0) playlist.tracks.splice(j, 1); save(); renderContent(); } }, '✕') : el('span'));
  return row;
}
const rows = (list, playlist, ctx) => list.map((t, i) => trackRow(t, list, i, playlist, ctx));

/* Vistas */
const tints = new Map();
// Color de la cabecera: el color medio de la portada, oscurecido (como en Spotify).
function tintFrom(art, node) {
  if (!art) return;
  const apply = (c) => node.style.setProperty('--tint', c);
  if (tints.has(art)) return apply(tints.get(art));
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    try {
      const c = Object.assign(document.createElement('canvas'), { width: 16, height: 16 }), x = c.getContext('2d');
      x.drawImage(img, 0, 0, 16, 16);
      const d = x.getImageData(0, 0, 16, 16).data;
      let r = 0, g = 0, b = 0, w = 0;
      for (let i = 0; i < d.length; i += 4) {
        const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
        const k = 1 + (mx - mn) / 40; // los colores vivos pesan más que los grises
        r += d[i] * k; g += d[i + 1] * k; b += d[i + 2] * k; w += k;
      }
      const col = `rgb(${Math.round(r / w * 0.62)}, ${Math.round(g / w * 0.62)}, ${Math.round(b / w * 0.62)})`;
      tints.set(art, col);
      apply(col);
    } catch { /* imagen sin permiso de lectura: se queda el color por defecto */ }
  };
  img.src = art;
}
function pageHeader(o) {
  const art = o.coverNode || el(o.onCover ? 'button' : 'div', { className: 'big', title: o.onCover ? 'Cambiar imagen' : '', onclick: o.onCover }, cover(o.art, o.round ? 'user' : 'note'));
  if (o.round) art.classList.add('round');
  const hdr = el('div', { className: 'hdr' }, art, el('div', { className: 'htext' },
    el('small', { textContent: o.kind }),
    el(o.onTitle ? 'button' : 'h1', { className: 'title', textContent: o.title, onclick: o.onTitle }),
    ...(o.desc ? [el('p', { className: 'desc', textContent: o.desc })] : []),
    el('div', { className: 'meta' }, ...o.meta)));
  tintFrom(o.art, hdr);
  return hdr;
}
// "Tú • N canciones" con tu foto pequeña, como en Spotify.
const who = () => el('span', { className: 'who' }, el('span', { className: 'mini' }, online() && state.avatar ? el('img', { src: state.avatar, alt: '' }) : icon('user')), el('b', { textContent: owner() }));
const SORTS = { custom: 'Orden personalizado', title: 'Título', artist: 'Artista', added: 'Fecha de adición' };
function sorted(list, how) {
  if (how === 'title') return [...list].sort((a, b) => a.title.localeCompare(b.title));
  if (how === 'artist') return [...list].sort((a, b) => (a.artist || '').localeCompare(b.artist || ''));
  if (how === 'added') return [...list].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  return list;
}
// Diálogo para buscar canciones y añadirlas a una lista.
function addSongsDialog(p) {
  const box = el('input', { placeholder: 'Busca canciones o artistas', maxLength: 100 });
  const out = el('div', { className: 'addresults' }, note('Escribe para buscar.'));
  let seq = 0;
  const paint = (tracks) => out.replaceChildren(...(tracks.length ? tracks : [note('Sin resultados.')]).map((t) => {
    if (t.tagName) return t;
    const b = el('button', { className: 'addrow' }, t.art ? el('img', { src: thumb(t.art), alt: '' }) : el('div', { className: 'noimg' }), el('div', { className: 'text' }, el('strong', { textContent: t.title }), el('span', { textContent: t.artist })), el('span', { className: 'chip' }));
    const mark = () => { b.lastChild.textContent = p.tracks.some((x) => key(x) === key(t)) ? 'Añadida ✓' : 'Añadir'; };
    mark();
    b.onclick = () => { toggleIn(t, p); mark(); renderLibrary(); };
    return b;
  }));
  let timer;
  box.oninput = () => {
    clearTimeout(timer);
    const q = box.value.trim();
    if (!q) return out.replaceChildren(note('Escribe para buscar.'));
    timer = setTimeout(async () => {
      const mine = ++seq, low = q.toLowerCase();
      const local = [...state.favorites, ...state.library, ...state.playlists.flatMap((x) => x.tracks)].filter((t) => `${t.title} ${t.artist}`.toLowerCase().includes(low));
      const seen = new Set(), uniq = (l) => l.filter((t) => !seen.has(key(t)) && seen.add(key(t)));
      paint(uniq(local).slice(0, 20));
      try { const r = await searchYouTube(q); if (mine === seq) paint(uniq([...local, ...(r.tracks || r)]).slice(0, 30)); } catch { /* sin conexión: se quedan las locales */ }
    }, 350);
  };
  const close = sheet('Añadir canciones', box, out, el('div', { className: 'sheetfoot' }, el('span'), el('button', { className: 'primary save', textContent: 'Listo', onclick: () => { close(); renderContent(); } })));
  box.focus();
}
function listPage(o) {
  const view = state.view;
  const menuable = view === 'favorites' || view === 'local' || view.startsWith('list:');
  const sortKey = state.listSort?.[view] || 'custom';
  const shownTracks = sorted(o.tracks, sortKey);
  const ctx = { kind: 'list', name: o.title };
  const thumbArt = o.art || o.tracks.find((t) => t.art)?.art;
  const more = el('button', { className: 'iconbtn', title: 'Más opciones', onclick: () => { const r = more.getBoundingClientRect(); openMenu(r.left, r.bottom + 4, listMenu(view)); } }, icon('more'));
  const actions = el('div', { className: 'actions toolbar' },
    el('button', { className: 'bigplay', title: 'Reproducir', onclick: () => (shownTracks.length ? playFrom(shownTracks, 0, ctx) : toast('La lista está vacía')) }, icon('play')),
    ...(thumbArt ? [el('button', { className: 'minicover', title: o.title, onclick: () => (o.onCover ? o.onCover() : null) }, cover(thumbArt, 'note'))] : []),
    el('button', { className: 'iconbtn', title: 'Aleatorio', onclick: () => {
      if (!shownTracks.length) return toast('La lista está vacía');
      state.shuffle = true;
      $('#shuffle').classList.add('on');
      playFrom(shownTracks, Math.floor(Math.random() * shownTracks.length), ctx);
    } }, icon('shuffle')),
    ...(o.p && isCollabOwner(o.p) ? [el('button', { className: 'iconbtn', title: 'Invitar a colaboradores', onclick: () => inviteDialog(o.p) }, icon('userplus'))] : []),
    ...(menuable ? [more] : []));
  const second = el('div', { className: 'actions2' },
    ...(o.p ? [el('button', { className: 'chip withicon', onclick: () => addSongsDialog(o.p) }, icon('plus'), 'Añadir')] : []),
    ...(o.extra || []));
  if (!o.tracks.length) return [pageHeader(o), actions, second, note(o.empty)];
  // Buscador dentro de la lista.
  const body = el('div', { className: 'tbody' });
  const box = el('input', { className: 'listsearch', placeholder: 'Buscar en la lista', hidden: true });
  const paintRows = () => {
    const q = box.value.trim().toLowerCase();
    const shown = shownTracks.map((t, i) => [t, i]).filter(([t]) => !q || `${t.title} ${t.artist}`.toLowerCase().includes(q));
    body.replaceChildren(...shown.map(([t, i]) => trackRow(t, shownTracks, i, o.p, ctx)));
  };
  box.oninput = paintRows;
  paintRows();
  const sb = el('button', { className: 'iconbtn', title: 'Buscar en la lista', onclick: () => { box.hidden = !box.hidden; if (!box.hidden) box.focus(); else { box.value = ''; paintRows(); } } }, icon('search'));
  const sortBtn = el('button', { className: 'listsort', onclick: () => {
    const r = sortBtn.getBoundingClientRect();
    openMenu(r.right - 220, r.bottom + 4, Object.entries(SORTS).map(([k, label]) => ({ label: `${k === sortKey ? '✓ ' : ''}${label}`, run: () => { state.listSort = { ...(state.listSort || {}), [view]: k }; renderContent(); } })));
  } }, el('span', { textContent: SORTS[sortKey] }), icon('sort'));
  actions.append(el('span', { className: 'grow' }), box, sb, sortBtn);
  const head = el('div', { className: 'thead' }, el('span', { textContent: '#' }), el('span'), el('span', { textContent: 'Título' }), el('span', { textContent: 'Origen' }), el('span', { textContent: 'Fecha en la que se añadió' }), el('span'), el('span'));
  return [pageHeader(o), actions, second, head, body];
}
const libItems = () => [
  { view: 'favorites', title: 'Canciones que te gustan', sub: `Lista • ${state.favorites.length} canciones`, node: el('div', { className: 'cover liked' }, icon('heart')) },
  { view: 'local', title: 'Mi música', sub: `Carpeta • ${state.library.length} canciones`, art: '' },
  ...state.playlists.map((p, i) => ({ view: `list:${i}`, title: p.name, sub: `${p.pinned ? '📌 ' : ''}${p.collab ? 'Colaborativa' : 'Lista'} • ${p.collab?.by || owner()}`, art: p.cover || p.tracks.find((t) => t.art)?.art })),
];
function renderLibrary() {
  let items;
  if (state.libTab === 'artists') items = state.following.map((f) => ({ title: f.name, sub: 'Artista', art: f.art, round: true, open: () => searchFor(f.name) }));
  else {
    const [fav, local, ...lists] = libItems();
    const order = lists.map((o, i) => ({ o, p: state.playlists[i] }));
    order.sort((x, y) => (!!y.p.pinned - !!x.p.pinned) || (state.libSort === 'alpha' ? x.o.title.localeCompare(y.o.title) : (y.p.touched || 0) - (x.p.touched || 0)));
    items = [fav, local, ...order.map((x) => x.o)];
  }
  const q = state.libQuery.trim().toLowerCase();
  if (q) items = items.filter((o) => o.title.toLowerCase().includes(q));
  $('#libSort span').textContent = state.libSort === 'alpha' ? 'Alfabético' : 'Recientes';
  document.querySelectorAll('[data-lib]').forEach((b) => b.classList.toggle('on', b.dataset.lib === state.libTab));
  $('#libList').replaceChildren(...(items.length ? items : [note(state.libTab === 'artists' ? 'Aún no sigues a ningún artista.' : 'Sin resultados.')]).map((o) => {
    if (o.tagName) return o;
    const b = el('button', { className: `libitem${o.view && state.view === o.view ? ' on' : ''}`, onclick: o.open || (() => go(o.view)) }, o.node || cover(o.art, o.round ? 'user' : 'note'),
      el('div', {}, el('strong', { textContent: o.title }), el('span', { textContent: o.sub })));
    if (o.round) b.firstChild.classList.add('roundcover');
    if (o.view) { b.dataset.view = o.view; if (/^(list:\d+|favorites|local)$/.test(o.view)) b.oncontextmenu = (e) => askMenu(e, listMenu(o.view)); }
    return b;
  }));
}
function homeView() {
  const { radio = [] } = state.home;
  const tab = state.homeTab;
  const chips = el('div', { className: 'homechips' }, ...[['all', 'Todo'], ['music', 'Música'], ['radio', 'Radio']].map(([id, name]) =>
    el('button', { className: `chip${tab === id ? ' on' : ''}`, textContent: name, onclick: () => { state.homeTab = id; state.expanded = ''; renderContent(); } })));
  const nodes = [chips];
  if (tab === 'all') nodes.push(el('div', { className: 'tiles' }, ...libItems().slice(0, 8).map((o) => el('button', { className: 'tile', onclick: () => go(o.view), oncontextmenu: (e) => askMenu(e, listMenu(o.view)) }, o.node || cover(o.art), el('span', { textContent: o.title })))));
  const section = (id, title, list) => {
    const open = state.expanded === id;
    nodes.push(el('div', { className: 'sechead' }, el('h3', { textContent: title }), list.length > 6 ? el('button', { className: 'linklike all', textContent: open ? 'Mostrar menos' : 'Mostrar todos', onclick: () => { state.expanded = open ? '' : id; renderContent(); } }) : el('span')),
      trackCards(open ? list.slice(0, 60) : list.slice(0, 15), open));
  };
  if (tab !== 'radio' && state.recent.length) section('recent', 'Reproducciones recientes', state.recent);
  if (tab !== 'radio') nodes.push(...discoverSections());
  if (tab !== 'music' && radio.length) section('radio', 'Radios en directo', radio);
  if (nodes.length === 1) nodes.push(note('Aquí aparecerán tus reproducciones y recomendaciones.'));
  return nodes;
}
function gateView() {
  return [el('div', { className: 'gate' },
    el('div', { className: 'cover gateicon' }, icon('user')),
    el('h2', { textContent: 'Inicia sesión para usar tu perfil' }),
    el('p', { textContent: 'Con una cuenta tendrás perfil con foto y nombre, seguidores, listas públicas y tus artistas del mes. Escuchar música y tus listas funciona sin cuenta.' }),
    el('div', { className: 'buttons' }, el('button', { className: 'primary', textContent: 'Iniciar sesión', onclick: () => accountDialog('signin') }), el('button', { className: 'chip', textContent: 'Crear cuenta', onclick: () => accountDialog('signup') })))];
}
function profileView() {
  if (!online()) return gateView();
  const pubs = state.playlists.map((p, i) => [p, i]).filter(([p]) => p.public !== false);
  const top = topArtists();
  const on = online();
  if (on && !social.loaded) loadSocial();
  const to = (sel) => () => ($(sel) || $('#following')).scrollIntoView({ behavior: 'smooth' });
  const nodes = [
    pageHeader({
      kind: 'Perfil', title: owner(), round: true, art: state.avatar, onCover: editProfile, onTitle: editProfile,
      meta: [`${pubs.length} listas públicas`, ' • ',
        on ? el('button', { className: 'linklike', textContent: `${social.followers.length} seguidores`, onclick: to('#fans') }) : el('span', { title: 'Conecta tu cuenta para tener seguidores', textContent: '0 seguidores' }), ' • ',
        el('button', { className: 'linklike', textContent: on ? `Sigue a ${social.following.length} usuarios` : `Sigue a ${state.following.length} artistas`, onclick: to('#friends') })],
    }),
    on ? el('p', {}, `Cuenta en línea: ${state.cloud.email} `, el('button', { className: 'chip', textContent: 'Cerrar sesión', onclick: () => logout() }))
      : el('div', { className: 'accountbox' }, el('p', { textContent: 'Conecta tu cuenta para que tus amigos puedan encontrarte, seguirte y ver tus listas públicas.' }), el('button', { className: 'primary', textContent: 'Conectar con amigos', onclick: () => accountDialog('signin') })),
    el('h3', { textContent: 'Artistas más escuchados este mes' }),
    el('div', { className: 'hint', textContent: 'Solo visibles para ti' }),
    top.length ? el('div', { className: 'cards' }, ...top.map(([n, a]) => artistCard(n, a.art, `${a.n} reproducciones`))) : note('Escucha música y aquí aparecerán tus artistas del mes.'),
    el('h3', { textContent: 'Listas públicas' }),
    pubs.length ? el('div', { className: 'cards' }, ...pubs.map(([p, i]) => card(p.name, p.desc || `De ${owner()}`, p.cover || p.tracks.find((t) => t.art)?.art, () => go(`list:${i}`)))) : note('Tus listas aparecerán aquí. Pulsa Crear en la biblioteca.'),
  ];
  if (on) nodes.push(
    el('h3', { id: 'friends', textContent: 'Amigos que sigues' }),
    social.following.length ? el('div', { className: 'cards' }, ...social.following.map(personCard)) : note('Busca a tus amigos por su nombre en el buscador y pulsa Seguir.'),
    el('h3', { id: 'fans', textContent: 'Te siguen' }),
    social.followers.length ? el('div', { className: 'cards' }, ...social.followers.map(personCard)) : note('Todavía no te sigue nadie.'));
  nodes.push(el('h3', { id: 'following', textContent: 'Artistas que sigues' }),
    state.following.length ? el('div', { className: 'cards' }, ...state.following.map((f) => artistCard(f.name, f.art, 'Artista'))) : note('Aún no sigues a ningún artista. Pulsa Seguir junto al artista que suena.'));
  return nodes;
}
function settingsView() {
  const lookUp = el('button', { className: 'primary', textContent: 'Buscar actualizaciones', onclick: async () => {
    lookUp.disabled = true;
    const r = await window.pikafy.checkUpdate(true);
    lookUp.disabled = false;
    if (r.available) { setUpdate(r.available); showUpdate(); } else if (r.message) toast(r.message);
  } });
  const input = el('input', { type: 'password', value: state.ytKey, placeholder: 'Clave de API de YouTube', size: 48 });
  return [
    el('h2', { className: 'ptitle', textContent: 'Ajustes' }),
    el('h3', { textContent: 'Actualizaciones' }),
    el('p', { textContent: `Versión instalada: ${state.version}. Cuando hay una nueva, Pikafy te avisa y la instalas con un clic.` }),
    el('p', {}, lookUp),
    el('p', {}, el('button', { className: 'chip', textContent: 'Instalar desde un archivo…', onclick: async () => { const msg = await window.pikafy.update(); if (msg) toast(msg); } })),
    el('h3', { textContent: 'Rendimiento' }),
    el('label', { className: 'check' }, el('input', { type: 'checkbox', checked: !!state.saver, onchange: (e) => { state.saver = e.target.checked; document.body.classList.toggle('saver', state.saver); save(); } }), 'Modo ahorro: sin animaciones ni desenfoques, y la interfaz se actualiza menos. Gasta menos CPU y batería.'),
    el('h3', { textContent: 'YouTube' }),
    el('label', { className: 'check' }, el('input', { type: 'checkbox', checked: state.liveYt !== false, onchange: (e) => { state.liveYt = e.target.checked; save(); } }), 'Buscar en YouTube mientras escribo (cada búsqueda gasta cuota diaria de tu clave)'),
    el('p', { textContent: 'Para buscar en YouTube necesitas una clave gratuita: crea un proyecto en Google Cloud, activa "YouTube Data API v3" y crea una clave de API. Tiene un límite diario de búsquedas.' }),
    el('p', {}, el('a', { href: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', target: '_blank', textContent: 'Abrir Google Cloud' })),
    el('p', {}, input, ' ', el('button', { className: 'primary', textContent: 'Guardar', onclick: () => { state.ytKey = input.value.trim(); save(); toast('Clave guardada'); } })),
  ];
}
function renderHeader() {
  const h = $('#header');
  h.hidden = state.view !== 'search';
  if (state.view !== 'search') return;
  h.replaceChildren(...[['all', 'Todo'], ...Object.entries(NAMES)].map(([id, name]) => el('button', { className: `chip${state.filter === id ? ' on' : ''}`, textContent: name, onclick: () => { state.filter = id; search(); } })));
}
function renderContent() {
  const c = $('#content');
  const scroll = c.scrollTop;
  const v = state.view;
  const p = openList();
  let nodes = [];
  if (v === 'home') nodes = homeView();
  else if (v === 'search') {
    for (const [s, r] of Object.entries(state.results)) {
      if (s === 'people') {
        if (!online()) { if (state.filter === 'people') nodes.push(note('Conecta tu cuenta en el Perfil para buscar amigos.')); continue; }
        if (!state.query.trim()) { if (state.filter === 'people') nodes.push(note('Escribe un nombre para buscar amigos.')); continue; }
        nodes.push(el('h3', { textContent: 'Personas' }));
        if (r.loading) nodes.push(note('Buscando…'));
        else if (r.error) nodes.push(note(`No disponible: ${r.error}`));
        else if (!r.tracks.length) nodes.push(note('Sin resultados.'));
        else nodes.push(el('div', { className: 'cards' }, ...r.tracks.map(personCard)));
        continue;
      }
      nodes.push(el('h3', { textContent: NAMES[s] }));
      if (r.loading) nodes.push(note('Buscando…'));
      else if (r.error) nodes.push(note(`No disponible: ${r.error}`));
      else if (!r.tracks.length) nodes.push(note(s === 'youtube' && !state.query ? 'Escribe algo para buscar en YouTube.' : 'Sin resultados.'));
      else nodes.push(...rows(r.tracks));
    }
  } else if (v === 'favorites') nodes = listPage({ kind: 'Lista', title: 'Canciones que te gustan', coverNode: el('div', { className: 'big' }, el('div', { className: 'cover liked' }, icon('heart'))), meta: [who(), ` • ${state.favorites.length} canciones`], tracks: state.favorites, empty: 'Pulsa ♡ en cualquier canción para guardarla aquí.' });
  else if (v === 'local') nodes = listPage({ kind: 'Carpeta', title: 'Mi música', art: '', meta: [`${state.library.length} canciones`], tracks: state.library, empty: 'Elige la carpeta donde tienes tus MP3, FLAC, M4A, OGG o WAV.',
    extra: [el('button', { className: 'chip', textContent: 'Elegir carpeta', onclick: async () => { state.library = await window.pikafy.pickFolder(); render(); } })] });
  else if (p) nodes = listPage({ kind: p.collab ? 'Lista colaborativa' : p.public !== false ? 'Lista pública' : 'Lista privada', title: p.name, desc: p.desc, art: p.cover || p.tracks.find((t) => t.art)?.art, onCover: () => editPlaylist(p),
    meta: [p.collab && p.collab.owner !== state.cloud?.uid ? el('b', { textContent: p.collab.by || 'Colaborativa' }) : who(), ` • ${p.tracks.length} canciones`], tracks: p.tracks, p, empty: 'Lista vacía. Busca canciones y añádelas con "+ Lista".',
    extra: [el('button', { className: 'chip withicon', onclick: () => editPlaylist(p) }, icon('edit'), 'Nombre e información')] });
  else if (v.startsWith('rec:')) nodes = recView();
  else if (v === 'profile') nodes = profileView();
  else if (v.startsWith('user:') || v.startsWith('rlist:')) nodes = userView();
  else if (v === 'queue') nodes = [el('h2', { className: 'ptitle', textContent: 'Cola' }), ...(state.queue.length ? rows(state.queue) : [note('La cola está vacía.')])];
  else if (v === 'settings') nodes = settingsView();
  else nodes = homeView();
  c.replaceChildren(...nodes);
  c.scrollTop = scroll;
}
function renderTop() {
  $('#avatar').replaceChildren(!online() ? icon('user') : state.avatar ? el('img', { src: state.avatar, alt: '' }) : el('b'));
  $('#avatar').title = online() ? 'Perfil' : 'Iniciar sesión';
}
function render() {
  renderLibrary();
  renderTop();
  renderHeader();
  if (!(state.view === 'settings' && $('#content').contains(document.activeElement))) renderContent();
}
const hist = { list: [{ view: 'home', query: '', filter: 'all' }], pos: 0 };
function updateNav() {
  $('#back').disabled = hist.pos === 0;
  $('#fwd').disabled = hist.pos >= hist.list.length - 1;
}
function go(view, fromHistory) {
  state.view = view;
  if (view.startsWith('list:') && state.playlists[Number(view.slice(5))]) { state.playlists[Number(view.slice(5))].touched = Date.now(); window.pikafy.save(state); }
  if (!fromHistory) {
    const last = hist.list[hist.pos];
    if (last.view !== view || last.query !== state.query) {
      hist.list = [...hist.list.slice(0, hist.pos + 1), { view, query: state.query, filter: state.filter }];
      hist.pos = hist.list.length - 1;
    }
  }
  updateNav();
  const c = $('#content');
  c.scrollTop = 0;
  document.activeElement?.blur();
  render();
  // Entrada suave de la página nueva.
  c.classList.remove('anim'); void c.offsetWidth; c.classList.add('anim');
  clearTimeout(go.t);
  go.t = setTimeout(() => c.classList.remove('anim'), 900);
}
function navigate(step) {
  const n = hist.pos + step;
  if (n < 0 || n >= hist.list.length) return;
  hist.pos = n;
  const e = hist.list[n];
  state.query = e.query; state.filter = e.filter;
  $('#find input').value = e.query;
  go(e.view, true);
  if (e.view === 'search' && searchedKey !== `${e.query}|${e.filter}`) search();
}

paintIcons();
$('#libSort').append(icon('sort'));
updatePlayButton();
$('#homeBtn').onclick = () => go('home');
$('#jamBtn').onclick = () => jamDialog();
$('#queueBtn').onclick = () => { state.queueOpen = !state.queueOpen; if (state.queueOpen) state.qtab = state.qtab || 'queue'; updateSide(); renderQueue(); };
$('#qclose').onclick = () => { state.queueOpen = false; lyr.active = -2; updateSide(); };
for (const b of document.querySelectorAll('#qtabs [data-q]')) b.onclick = () => { state.qtab = b.dataset.q; renderQueue(); };
$('#create').onclick = (e) => {
  e.stopPropagation();
  const r = $('#create').getBoundingClientRect(), m = $('#createMenu');
  m.style.left = `${Math.max(8, r.right - 190)}px`; m.style.top = `${r.bottom + 6}px`;
  m.hidden = !m.hidden;
};
$('#newList').onclick = () => editPlaylist(null);
$('#importList').onclick = () => importDialog();
$('#friendsBtn').onclick = (e) => { e.stopPropagation(); if (typeof toggleFriends === 'function') toggleFriends(); };
$('#avatar').onclick = (e) => {
  e.stopPropagation();
  $('#menuProfile').textContent = online() ? 'Perfil' : 'Iniciar sesión o crear cuenta';
  $('#menuSign').hidden = !online();
  $('#menu').hidden = !$('#menu').hidden;
};
document.addEventListener('click', (e) => {
  if (!e.target.closest('.ctxmenu') && performance.now() - (openMenu.at || 0) > 80) closeMenu();
  $('#menu').hidden = true;
  $('#createMenu').hidden = true;
  if (!e.target.closest('#addMenu')) closeAddMenu();
  if (!e.target.closest('#friendsPanel')) $('#friendsPanel').hidden = true;
  if (!e.target.closest('#find, #addMenu')) hideSuggest();
});
$('#menuProfile').onclick = () => (online() ? go('profile') : accountDialog('signin'));
$('#menuSign').onclick = () => logout();
$('#menuSettings').onclick = () => go('settings');
$('#follow').onclick = () => { const t = current(); if (t) toggleFollow(artistName(t), t.art); };
$('#find').onsubmit = (e) => {
  e.preventDefault();
  clearTimeout(sugTimer); sugRun++; hideSuggest();
  state.query = $('#find input').value;
  go('search');
  search();
};
$('#play').onclick = toggle;
$('#next').onclick = next;
$('#prev').onclick = prev;
for (const name of ['shuffle', 'repeat']) $(`#${name}`).onclick = () => { if (jamGuard()) return; state[name] = !state[name]; $(`#${name}`).classList.toggle('on', state[name]); fsRefresh(); };
$('#volume').oninput = (e) => setVolume(Number(e.target.value));
let preMute = 0;
$('#muteBtn').onclick = () => { if (state.volume > 0) { preMute = state.volume; setVolume(0); } else setVolume(preMute || 80); save(); };
$('#fullBtn').onclick = () => openFs();
$('#back').onclick = () => navigate(-1);
$('#fwd').onclick = () => navigate(1);
$('#addBtn').onclick = (e) => { e.stopPropagation(); if (current()) openAddMenu(current(), $('#addBtn')); };
$('#npAdd').onclick = (e) => { e.stopPropagation(); if (current()) openAddMenu(current(), $('#npAdd')); };
$('#libSearchBtn').onclick = () => {
  const box = $('#libSearch');
  box.hidden = !box.hidden;
  if (box.hidden) { box.value = ''; state.libQuery = ''; renderLibrary(); } else box.focus();
};
$('#libSearch').oninput = (e) => { state.libQuery = e.target.value; renderLibrary(); };
$('#libSort').onclick = () => { state.libSort = state.libSort === 'alpha' ? 'recent' : 'alpha'; renderLibrary(); };
document.querySelectorAll('[data-lib]').forEach((b) => (b.onclick = () => { state.libTab = b.dataset.lib; renderLibrary(); }));
$('#volume').onchange = save;
$('#seek').oninput = (e) => {
  if (jamGuard()) return;
  const f = e.target.value / 1000;
  if (current()?.source === 'youtube') yt?.seekTo?.(f * yt.getDuration(), true);
  else if (isFinite(audio.duration)) audio.currentTime = f * audio.duration;
};
audio.onplay = audio.onpause = updatePlayButton;
audio.onplaying = () => (failures = 0);
audio.onended = ended;
audio.onerror = () => { if (audio.getAttribute('src')) failed(); };
let seekTick = 0;
setInterval(() => {
  if (state.saver && seekTick++ % 2) return; // modo ahorro: la barra se actualiza cada segundo
  const isYt = current()?.source === 'youtube';
  const pos = isYt ? yt?.getCurrentTime?.() || 0 : audio.currentTime;
  const dur = isYt ? yt?.getDuration?.() || 0 : audio.duration;
  $('#cur').textContent = time(pos);
  $('#dur').textContent = current()?.source === 'radio' ? 'directo' : time(dur);
  const f = isFinite(dur) && dur > 0 ? (pos / dur) * 1000 : 0;
  if (document.activeElement !== $('#seek')) $('#seek').value = f;
  if (fsOpen) {
    $('#fsCur').textContent = time(pos);
    $('#fsRem').textContent = current()?.source === 'radio' ? 'directo' : isFinite(dur) && dur > 0 ? `-${time(Math.max(dur - pos, 0))}` : '0:00';
    if (document.activeElement !== $('#fsSeek')) $('#fsSeek').value = f;
  }
}, 500);
$('#seek').onchange = (e) => e.target.blur();
window.pikafy.onControl((action) => {
  if (action === 'toggle') toggle();
  if (action === 'next') next();
  if (action === 'prev') prev();
  if (action === 'hidden' && current()?.source === 'youtube') yt?.pauseVideo?.();
});

window.addEventListener('DOMContentLoaded', async () => {
  const data = await window.pikafy.load();
  for (const k of ['favorites', 'playlists', 'ytKey', 'volume', 'recent', 'profile', 'offsets', 'myLyrics', 'animate', 'avatar', 'following', 'plays', 'cloud', 'sync', 'seen', 'share', 'last', 'liveYt', 'saver', 'libW', 'sideW', 'disc']) if (data[k] !== undefined) state[k] = data[k];
  document.body.classList.toggle('saver', !!state.saver);
  applyWidths();
  setVolume(state.volume);
  const gone = purgeAudius();
  if (gone) { window.pikafy.save(state); setTimeout(() => toast(`Audius ya no está en la app: se quitaron ${gone} canciones guardadas de ahí.`), 1500); }
  if (state.last?.queue?.length) {
    // Se recuerda lo último que sonaba: aparece en la barra y suena al pulsar play.
    state.queue = state.last.queue;
    state.ctx = state.last.ctx || null;
    state.index = Math.min(Math.max(state.last.index || 0, 0), state.queue.length - 1);
    idle = true;
    showNow();
    // Como Spotify: al abrir, el panel de la derecha ya enseña el vídeo y la letra de la última canción.
    updateSide();
    const t0 = current();
    if (t0?.source === 'youtube' && !t0.pending && !document.hidden && /^[\w-]{11}$/.test(t0.id)) {
      loadYouTube().then((player) => { if (idle && current() && key(current()) === key(t0)) { player.setVolume(state.volume); player.cueVideoById(t0.id); } }).catch(() => {});
    }
  }
  render();
  if (!online()) accountDialog('signin');
  state.library = await window.pikafy.library();
  render();
  setAnimation(state.animate);
  state.version = await window.pikafy.version();
  window.pikafy.ready();
  if (online()) whatsNew();
  // Busca actualizaciones al abrir y cada hora.
  const autoUpdate = () => window.pikafy.checkUpdate(false).then((r) => { if (r.available) setUpdate(r.available); });
  autoUpdate();
  setInterval(autoUpdate, 60 * 60 * 1000);
  loadHome();
  cloudStart();
});

/* ---------- Pantalla completa (letra + portada) ---------- */
const fsIcons = { '#fsExit': 'compress', '#fsPrev': 'prev', '#fsNext': 'next', '#fsShuffle': 'shuffle', '#fsRepeat': 'repeat', '#fsLyrics': 'lyrics' };
for (const [sel, name] of Object.entries(fsIcons)) $(sel).replaceChildren(icon(name));
// Los vídeos de YouTube se ven siempre: en este modo el propio reproductor ocupa el sitio de la portada.
function fsPlaceVideo() {
  const v = $('#video');
  if (!fsOpen || current()?.source !== 'youtube') { if (v.hasAttribute('style')) { v.removeAttribute('style'); delete v.dataset.fs; yt?.setSize?.(340, 220); } return; }
  const r = $('#fsArt').getBoundingClientRect();
  const sig = [r.left, r.top, r.width, r.height].map(Math.round).join();
  if (v.dataset.fs === sig && v.style.position === 'fixed') return;
  v.dataset.fs = sig;
  Object.assign(v.style, { position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, padding: '0', zIndex: '60', background: '#000', borderRadius: '10px', overflow: 'hidden' });
  v.querySelector('iframe')?.style.setProperty('width', '100%'); v.querySelector('iframe')?.style.setProperty('height', '100%');
  yt?.setSize?.(r.width, r.height);
}
// Fondo: se sacan los colores dominantes de la portada y se pintan como degradado suave (no se ve la imagen).
const palettes = new Map();
const rgb2hsl = (r, g, b) => {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = mx === r ? ((g - b) / d + (g < b ? 6 : 0)) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
};
function pickColors(d) {
  const bins = new Map();
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) continue;
    const [h, s, l] = rgb2hsl(d[i], d[i + 1], d[i + 2]);
    if (l < 0.07 || l > 0.97) continue;
    const w = (0.2 + s) * (1 - Math.abs(l - 0.5)), k = Math.floor(h / 30) * 4 + Math.min(3, Math.floor(l * 4));
    const b = bins.get(k) || { w: 0, r: 0, g: 0, b: 0 };
    b.w += w; b.r += d[i] * w; b.g += d[i + 1] * w; b.b += d[i + 2] * w;
    bins.set(k, b);
  }
  const cols = [];
  for (const b of [...bins.values()].sort((x, y) => y.w - x.w)) {
    const c = [b.r / b.w, b.g / b.w, b.b / b.w];
    if (cols.every((p) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) > 70)) cols.push(c);
    if (cols.length === 4) break;
  }
  if (!cols.length) cols.push([70, 70, 78]);
  while (cols.length < 4) cols.push(cols[cols.length % cols.length].map((v, i) => Math.max(0, Math.min(255, v * (cols.length % 2 ? 0.7 : 1.25)))));
  return cols.map(([r, g, b]) => {
    const [h, s, l] = rgb2hsl(r, g, b);
    return `hsl(${Math.round(h)} ${Math.round(Math.min(s * 1.15, 0.85) * 100)}% ${Math.round(Math.min(Math.max(l * 0.7, 0.13), 0.37) * 100)}%)`;
  });
}
function readPixels(src, cors) {
  return new Promise((ok, fail) => {
    const img = new Image();
    if (cors) img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = Object.assign(document.createElement('canvas'), { width: 24, height: 24 }), x = c.getContext('2d');
        x.drawImage(img, 0, 0, 24, 24);
        ok(x.getImageData(0, 0, 24, 24).data);
      } catch (e) { fail(e); }
    };
    img.onerror = fail;
    img.src = src;
  });
}
async function artPalette(url) {
  if (palettes.has(url)) return palettes.get(url);
  let data = null;
  try { data = await readPixels(url, true); } catch {
    const uri = await window.pikafy.artData(url).catch(() => null); // la web de la imagen no deja leerla desde aquí: la pide la app
    if (uri) data = await readPixels(uri, false).catch(() => null);
  }
  const cols = data ? pickColors(data) : null;
  if (palettes.size > 80) palettes.delete(palettes.keys().next().value);
  palettes.set(url, cols);
  return cols;
}
const FS_DEFAULT = ['hsl(270 40% 22%)', 'hsl(250 35% 16%)', 'hsl(285 38% 18%)', 'hsl(260 30% 14%)'];
let bgRun = 0;
async function paintFsBg(art) {
  const run = ++bgRun;
  const cols = (art && (await artPalette(thumb(art)))) || FS_DEFAULT;
  if (run !== bgRun) return;
  const [a, b, c, d] = cols;
  $('#fsBg').style.background = `radial-gradient(65% 75% at 10% 15%, ${a}, transparent 72%), radial-gradient(60% 70% at 92% 20%, ${b}, transparent 72%), radial-gradient(65% 75% at 18% 95%, ${c}, transparent 72%), radial-gradient(60% 70% at 88% 92%, ${d}, transparent 72%), ${a}`;
}
function fsRefresh(track) {
  if (!fsOpen) return;
  const t = current();
  if (track) {
    $('#fsTitle').textContent = t?.title || '';
    $('#fsArtist').textContent = t?.artist || '';
    const yv = t?.source === 'youtube';
    $('#fs').classList.toggle('wide', yv);
    $('#fsArt').replaceChildren(!yv && t ? cover(t.art) : '');
    paintFsBg(t?.art);
    requestAnimationFrame(() => { delete $('#video').dataset.fs; fsPlaceVideo(); });
  }
  $('#fsPlay').replaceChildren(icon(isPlaying() ? 'pause' : 'play'));
  $('#fsMute').replaceChildren(icon(state.volume === 0 ? 'mute' : 'volume'));
  $('#fsVolume').value = state.volume;
  $('#fsShuffle').classList.toggle('on', !!state.shuffle);
  $('#fsRepeat').classList.toggle('on', !!state.repeat);
  $('#fsLyrics').classList.toggle('on', lyr.on);
  $('#fs').classList.toggle('nolyrics', !lyr.on || t?.source === 'radio');
  fsPlaceVideo(); // el hueco de la portada puede haber cambiado de sitio: el vídeo lo sigue al instante
}
const recenter = () => { if (fsOpen && !lyr.userScroll) lyr.active = -2; };
function openFs() {
  if (!current() || fsOpen) return;
  fsOpen = true;
  state.queueOpen = false; updateSide();
  $('#fs').hidden = false;
  document.body.classList.add('fsopen');
  $('#fsRight').append($('#lyrics'), $('#source'));
  lyr.active = -2; // fuerza a centrar la línea actual en el nuevo contenedor
  setTimeout(recenter, 450); setTimeout(recenter, 1200); // y otra vez cuando la ventana ya está en pantalla completa
  fsRefresh(true);
  document.documentElement.requestFullscreen?.().catch(() => {});
}
function closeFs() {
  if (!fsOpen) return;
  fsOpen = false;
  $('#fs').hidden = true;
  document.body.classList.remove('fsopen');
  $('#lyricsPanel').prepend($('#lyrics')); $('#lyricsPanel').append($('#source'));
  lyr.active = -2;
  fsPlaceVideo();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
$('#fsExit').onclick = closeFs;
const fsWatch = new ResizeObserver(() => { if (fsOpen) fsPlaceVideo(); });
fsWatch.observe($('#fsArt')); fsWatch.observe($('#fsLeft')); fsWatch.observe($('#fsMain'));
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) closeFs(); else if (fsOpen) setTimeout(fsPlaceVideo, 80); });
let resizeT = 0;
addEventListener('resize', () => { if (!fsOpen) return; fsPlaceVideo(); clearTimeout(resizeT); resizeT = setTimeout(recenter, 200); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && fsOpen) closeFs(); });
$('#fsPlay').onclick = toggle;
$('#fsNext').onclick = next;
$('#fsPrev').onclick = prev;
$('#fsShuffle').onclick = () => $('#shuffle').click();
$('#fsRepeat').onclick = () => $('#repeat').click();
$('#fsLyrics').onclick = () => { $('#lyricsButton').click(); fsRefresh(); };
$('#fsVolume').oninput = (e) => setVolume(Number(e.target.value));
$('#fsMute').onclick = () => $('#muteBtn').click();
$('#fsSeek').oninput = (e) => { $('#seek').value = e.target.value; $('#seek').oninput({ target: $('#seek') }); };
$('#fsSeek').onchange = (e) => e.target.blur();
$('#fsVolume').onchange = save;

/* ---------- Cola (panel derecho, como en Spotify) ---------- */
function qRow(t, onclick, playing) {
  return el('button', { className: `qrow${playing ? ' playing' : ''}`, onclick },
    el('div', { className: 'qart' }, cover(t.art)),
    el('div', { className: 'qtext' }, el('strong', { textContent: t.title }), el('span', { textContent: t.by ? `${t.artist} • añadida por ${t.by}` : t.artist })));
}
function renderQueue() {
  if (!state.queueOpen) return;
  const box = $('#queueBody'), tab = state.qtab || 'queue', t = current();
  for (const b of document.querySelectorAll('#qtabs [data-q]')) b.classList.toggle('on', b.dataset.q === tab);
  const head = (text) => el('h4', { textContent: text }), note = (text) => el('p', { className: 'qnote', textContent: text });
  const out = [];
  if (jam.role) out.push(el('button', { className: 'jambanner', onclick: () => jamDialog() }, icon('jam'), el('span', { textContent: jam.role === 'host' ? `Jam activa • código ${jam.code}` : `Jam de ${jam.hostName}` }), el('small', { textContent: `${jam.members.length + (jam.role === 'host' ? 1 : 0)} participantes` })));
  if (tab === 'queue') {
    if (t) out.push(head('Sonando'), qRow(t, () => toggle(), true));
    const rest = state.queue.slice(state.index + 1);
    const c = state.ctx;
    const title = c?.kind === 'list' ? `A continuación de ${c.name}` : c?.kind === 'artist' && c.name ? `Más de ${c.name} y relacionadas` : 'A continuación';
    if (rest.length) out.push(head(title), ...rest.slice(0, 150).map((x, k) => qRow(x, () => { if (jamGuard()) return; state.index = state.index + 1 + k; start(); })));
    else out.push(note(fillBusy ? 'Buscando canciones relacionadas…' : c?.kind === 'artist' && !state.ytKey ? 'No tengo más canciones de este artista. Con una clave de YouTube (en Ajustes) busco más.' : 'No hay más canciones en la cola.'));
    if (state.shuffle && rest.length) out.push(note('Aleatorio activado: la siguiente canción se elige al azar.'));
  } else {
    const list = state.recent.filter((x) => !t || key(x) !== key(t));
    out.push(head('Escuchado recientemente'), ...(list.length ? list.map((x) => qRow(x, () => playFrom([x], 0))) : [note('Todavía no has escuchado nada.')]));
  }
  const keep = box.scrollTop;
  box.replaceChildren(...out);
  box.scrollTop = keep;
}

/* ---------- Importar listas de Spotify / Apple Music ---------- */
// Las canciones importadas solo traen título y artista. Quedan "pendientes" y se buscan en YouTube al reproducirlas
// (cada búsqueda gasta cuota de tu clave, así se reparte según lo que escuches). El resultado se guarda para siempre.
const tidy = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150);
const hash36 = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.codePointAt(0), 16777619); return (h >>> 0).toString(36); };
const pendingTrack = (x) => ({ source: 'youtube', id: `q:${hash36(`${x.artist}|${x.title}`.toLowerCase())}`, pending: true, title: x.title, artist: x.artist, art: '', addedAt: Date.now() });
let pendRun = 0;
async function matchTrack(t) {
  const res = await searchYouTube(`${t.artist} ${t.title}`);
  if (!res.length) return null;
  const want = norm(clean(t.title)), who = norm(t.artist.split(',')[0]);
  const bad = /\b(karaoke|cover|instrumental|nightcore|sped up|slowed|reverb|8d|remix|live|en vivo|tribute|tutorial|reaction)\b/i;
  const score = (x, i) => {
    const name = norm(clean(x.title));
    return (name.includes(want) ? 100 : 0) + (who && (norm(x.artist).includes(who) || ` ${name} `.includes(` ${who} `)) ? 50 : 0) + (/topic$/i.test(x.artist) ? 20 : 0) + (/official|oficial/i.test(x.title) ? 10 : 0) - (bad.test(x.title) && !bad.test(t.title) ? 80 : 0) - i;
  };
  return res.map((x, i) => [score(x, i), x]).sort((p, q) => q[0] - p[0])[0][1];
}
async function resolvePending(t) {
  const run = ++pendRun;
  toast(`Buscando «${t.title}» en YouTube…`);
  let found;
  try { found = await matchTrack(t); } catch (e) { return toast(e.message); }
  const now = current();
  if (run !== pendRun || !now || key(now) !== key(t)) return; // mientras tanto se eligió otra canción
  if (!found) {
    toast(`No he encontrado «${t.title}» en YouTube.`);
    if (++failures < 5 && state.index < state.queue.length - 1) { state.index++; start(); }
    return;
  }
  const real = { source: 'youtube', id: found.id, title: t.title, artist: t.artist, art: found.art || '', ...(t.addedAt ? { addedAt: t.addedAt } : {}) };
  const old = key(t);
  for (const arr of [state.queue, state.favorites, state.recent, ...state.playlists.map((p) => p.tracks)]) for (let i = 0; i < arr.length; i++) if (arr[i] && key(arr[i]) === old) arr[i] = { ...real };
  save(); render();
  start();
}

// Lectores de archivos: devuelven [{ name, tracks: [{ title, artist }] }]
function decodeText(buf) {
  const b = new Uint8Array(buf);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  return new TextDecoder('utf-8').decode(b).replace(/^\ufeff/, '');
}
function parseDelimited(text, d) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === d) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
function tableTracks(rows) {
  if (rows.length < 2) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const find = (names) => { for (const n of names) { const i = head.indexOf(n); if (i >= 0) return i; } return -1; };
  const ti = find(['track name', 'trackname', 'song name', 'song', 'title', 'name', 'nombre', 'canción', 'cancion', 'track']);
  const ai = find(['artist name(s)', 'artist name', 'artistname', 'artist', 'artists', 'artista', 'artistas', 'album artist']);
  if (ti < 0 || ai < 0) return [];
  return rows.slice(1).map((r) => ({ title: tidy(r[ti]), artist: tidy(r[ai]).replace(/;\s*/g, ', ') }));
}
const nm = (v) => (typeof v === 'string' ? v : v?.name);
function jsonTrack(o) {
  if (!o || typeof o !== 'object') return null;
  const tr = typeof o.track === 'object' && o.track ? o.track : null;
  const title = o.trackName ?? tr?.trackName ?? tr?.name ?? (typeof o.track === 'string' ? o.track : null) ?? o.title ?? o.name;
  const arts = Array.isArray(o.artists) ? o.artists : Array.isArray(tr?.artists) ? tr.artists : null;
  const artist = o.artistName ?? tr?.artistName ?? (arts ? arts.map(nm).filter(Boolean).join(', ') : null) ?? nm(o.artist) ?? nm(tr?.artist);
  return title && artist ? { title: tidy(title), artist: tidy(artist) } : null;
}
function fromJson(data, name) {
  const out = [];
  const add = (n, arr) => { const tracks = (arr || []).map(jsonTrack).filter(Boolean); if (tracks.length) out.push({ name: n, tracks }); };
  if (Array.isArray(data)) add(name, data);
  else if (data && typeof data === 'object') {
    if (Array.isArray(data.playlists)) for (const p of data.playlists) add(tidy(p?.name) || name, p?.items || p?.tracks || (Array.isArray(p) ? p : []));
    if (Array.isArray(data.tracks)) add(Array.isArray(data.playlists) ? 'Canciones que te gustan (Spotify)' : name, data.tracks);
    if (Array.isArray(data.items)) add(name, data.items);
  }
  return out;
}
function fromPlist(text, name) {
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  const root = doc.querySelector('plist > dict');
  if (doc.querySelector('parsererror') || !root) return [];
  const dictOf = (d) => { const o = {}, k = [...d.children]; for (let i = 0; i < k.length - 1; i += 2) if (k[i].tagName === 'key') o[k[i].textContent] = k[i + 1]; return o; };
  const top = dictOf(root), tracks = new Map();
  if (top.Tracks) for (const [id, node] of Object.entries(dictOf(top.Tracks))) { const o = dictOf(node); tracks.set(id, { title: tidy(o.Name?.textContent), artist: tidy(o.Artist?.textContent || o['Album Artist']?.textContent) }); }
  const out = [];
  for (const pl of top.Playlists?.children || []) {
    const o = dictOf(pl), title = tidy(o.Name?.textContent);
    if (!title || o.Master || o['Distinguished Kind']) continue;
    const items = [...(o['Playlist Items']?.children || [])].map((it) => tracks.get(dictOf(it)['Track ID']?.textContent)).filter(Boolean);
    if (items.length) out.push({ name: title, tracks: items });
  }
  return out;
}
function fromLines(text, name) {
  const tracks = [];
  let pendingInfo = null;
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    const ext = /^#EXTINF:[^,]*,(.*)$/.exec(l);
    const split = (s) => { const i = s.indexOf(' - '); return i > 0 ? { artist: tidy(s.slice(0, i)), title: tidy(s.slice(i + 3)) } : null; };
    if (ext) { pendingInfo = split(ext[1]); continue; }
    if (l.startsWith('#')) continue;
    const t = pendingInfo || split(l.replace(/^.*[\\/]/, '').replace(/\.[a-z0-9]{2,4}$/i, ''));
    pendingInfo = null;
    if (t) tracks.push(t);
  }
  return tracks.length ? [{ name, tracks }] : [];
}
function parseImport(text, fileName) {
  const name = tidy(fileName.replace(/\.[^.]+$/, '')) || 'Lista importada';
  const t = text.trim();
  let out = [];
  if (t.startsWith('{') || t.startsWith('[')) { try { out = fromJson(JSON.parse(t), name); } catch { out = []; } }
  else if (t.startsWith('<')) out = fromPlist(t, name);
  else if (/^#EXTM3U|^#EXTINF/m.test(t)) out = fromLines(t, name);
  else {
    const first = t.split('\n')[0];
    const d = first.includes('\t') ? '\t' : first.includes(',') ? ',' : first.includes(';') ? ';' : null;
    const table = d ? tableTracks(parseDelimited(t, d)) : [];
    out = table.length ? [{ name, tracks: table }] : fromLines(t, name);
  }
  // limpieza: sin vacías ni repetidas, con tope
  return out.map((l) => {
    const seen = new Set();
    const tracks = l.tracks.filter((x) => x.title && x.artist && !seen.has(`${x.artist}|${x.title}`.toLowerCase()) && seen.add(`${x.artist}|${x.title}`.toLowerCase())).slice(0, 2000);
    return { name: tidy(l.name) || name, tracks };
  }).filter((l) => l.tracks.length).slice(0, 100);
}
function importDialog() {
  let lists = [], fileName = '';
  const file = el('input', { type: 'file', accept: '.csv,.tsv,.txt,.json,.xml,.plist,.m3u,.m3u8', hidden: true });
  const pick = el('button', { className: 'chip', textContent: 'Elegir archivo…', onclick: () => file.click() });
  const info = el('p', { className: 'qnote', textContent: 'Elige un archivo de lista exportado de Spotify (CSV de Exportify o tus datos en JSON) o de Apple Music (exportar lista como texto, XML o M3U8).' });
  const box = el('div', { className: 'importlist' });
  const ok = el('button', { className: 'primary', textContent: 'Importar', disabled: true });
  const buttons = el('div', { className: 'buttons' }, el('button', { className: 'chip', textContent: 'Cancelar', onclick: () => close() }), ok);
  const close = modal('Importar lista', info, el('p', {}, pick, file, el('button', { className: 'chip', textContent: 'Pegar código de Pikafy…', onclick: () => { close(); codeImportDialog(); } })), box, buttons);
  const refresh = () => {
    const n = lists.filter((l) => l.on).length;
    ok.disabled = !n;
    ok.textContent = n > 1 ? `Importar ${n} listas` : 'Importar';
  };
  file.onchange = async () => {
    const f = file.files[0];
    if (!f) return;
    box.replaceChildren(); lists = []; refresh();
    if (f.size > 8 * 1024 * 1024) return (info.textContent = 'El archivo es demasiado grande (máximo 8 MB).');
    try { lists = parseImport(decodeText(await f.arrayBuffer()), f.name).map((l) => ({ ...l, on: true })); } catch { lists = []; }
    fileName = f.name; pick.textContent = f.name;
    if (!lists.length) return (info.textContent = 'No he encontrado canciones en ese archivo. Necesito una columna de título y otra de artista.');
    info.textContent = `Se han encontrado ${lists.reduce((n, l) => n + l.tracks.length, 0)} canciones. Se buscarán en YouTube la primera vez que las reproduzcas.`;
    box.replaceChildren(...lists.map((l) => el('label', { className: 'check' }, el('input', { type: 'checkbox', checked: true, onchange: (e) => { l.on = e.target.checked; refresh(); } }), `${l.name} (${l.tracks.length} canciones)`)));
    refresh();
  };
  ok.onclick = () => {
    let last;
    for (const l of lists.filter((x) => x.on)) {
      last = { id: crypto.randomUUID(), name: l.name, desc: `Importada de ${fileName}`, cover: '', public: false, tracks: l.tracks.map(pendingTrack) };
      state.playlists.push(last);
    }
    save(); close();
    if (last) go(`list:${state.playlists.indexOf(last)}`);
    toast('Lista importada. Es privada: puedes hacerla pública al editarla.');
  };
}

/* ---------- Menús al hacer clic derecho y paneles redimensionables ---------- */
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
addEventListener('resize', closeMenu);
addEventListener('blur', closeMenu);
// Clic derecho en la cabecera de una lista: el mismo menú que en la biblioteca.
$('#content').addEventListener('contextmenu', (e) => {
  if (e.defaultPrevented || e.target.closest('input, textarea')) return;
  const v = state.view;
  if (v === 'favorites' || v === 'local' || (v.startsWith('list:') && state.playlists[Number(v.slice(5))])) askMenu(e, listMenu(v));
});
const WIDTHS = { lib: { var: '--libw', min: 220, max: 480, def: 300, key: 'libW' }, side: { var: '--sidew', min: 280, max: 620, def: 356, key: 'sideW' } };
function applyWidths() {
  for (const w of Object.values(WIDTHS)) document.body.style.setProperty(w.var, `${Math.min(w.max, Math.max(w.min, state[w.key] || w.def))}px`);
}
function setupResizers() {
  for (const [name, w] of Object.entries(WIDTHS)) {
    const h = el('div', { id: `${name}Resize`, className: 'resizer', role: 'separator', title: 'Arrastra para cambiar el ancho (doble clic: restablecer)' });
    document.body.append(h);
    const widthAt = (x) => (name === 'lib' ? x - 8 : innerWidth - 8 - x);
    h.onpointerdown = (e) => { h.setPointerCapture(e.pointerId); document.body.classList.add('resizing'); e.preventDefault(); };
    h.onpointermove = (e) => {
      if (!h.hasPointerCapture(e.pointerId)) return;
      state[w.key] = Math.round(Math.min(w.max, Math.max(w.min, widthAt(e.clientX))));
      applyWidths();
    };
    const end = (e) => { if (h.hasPointerCapture(e.pointerId)) h.releasePointerCapture(e.pointerId); document.body.classList.remove('resizing'); save(); };
    h.onpointerup = end; h.onpointercancel = end;
    h.ondblclick = () => { state[w.key] = w.def; applyWidths(); save(); };
  }
}
setupResizers();
applyWidths();
