const $ = (s) => document.querySelector(s);
const audio = new Audio();
const NAMES = { youtube: 'YouTube', audius: 'Audius', radio: 'Radio', local: 'Mi música', people: 'Personas' };
const state = { view: 'home', sync: null, seen: '', update: null, offered: '', recent: [], profile: '', avatar: '', following: [], plays: {}, cloud: null, remote: null, offsets: {}, myLyrics: {}, animate: true, version: '', home: {}, group: null, filter: 'all', query: '', results: {}, library: [], favorites: [], playlists: [], ytKey: '', volume: 80, queue: [], index: -1, shuffle: false, repeat: false };
let yt = null, ytReady = null, searchRun = 0, loadRun = 0, failures = 0;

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
const SOURCES = { youtube: searchYouTube, audius: searchAudius, radio: searchRadio, local: searchLocal, people: (q) => searchPeople(q) };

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
  countPlay(t);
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
  updateFollow();
}

/* ---------- Biblioteca, listas y perfil ---------- */
// Iconos propios de trazo, en una cuadrícula de 24x24.
const ICONS = {
  heart: '<path class="fill" d="M12 20.5S3 15 3 9a4.5 4.5 0 0 1 9-1.5A4.5 4.5 0 0 1 21 9c0 6-9 11.5-9 11.5z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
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
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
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

function cover(art, ic = 'note') {
  const box = el('div', { className: 'cover' }, icon(ic));
  if (art) box.append(el('img', { src: art.replace('/default.jpg', '/hqdefault.jpg').replace('150x150', '480x480'), alt: '', onerror() { this.remove(); } }));
  return box;
}

const card = (title, subtitle, art, onclick) =>
  el('button', { className: 'card', onclick }, cover(art), el('strong', { textContent: title }), el('span', { textContent: subtitle }));
const trackCards = (list) => el('div', { className: 'cards' }, ...list.map((t, i) => card(t.title, t.artist, t.art, () => playFrom(list, i))));
async function loadHome() {
  await Promise.all([['audius', searchAudius], ['radio', searchRadio]].map(async ([k, fn]) => {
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
function picker(draft, field, round) {
  const pic = el('button', { type: 'button', className: `picture${round ? ' round' : ''}`, title: 'Elegir imagen', onclick: () => pickImage((url) => { draft[field] = url; paint(); }) });
  const paint = () => pic.replaceChildren(cover(draft[field], round ? 'user' : 'note'), el('span', { className: 'cap', textContent: 'Elegir foto' }));
  paint();
  return pic;
}
function editPlaylist(p) {
  const draft = { cover: p?.cover || '' };
  const name = el('input', { value: p?.name || '', placeholder: 'Mi lista', maxLength: 80 });
  const desc = el('textarea', { rows: 4, maxLength: 300, placeholder: 'Añade una descripción opcional', value: p?.desc || '' });
  const pub = el('input', { type: 'checkbox', checked: p ? p.public !== false : true });
  const buttons = el('div', { className: 'buttons' });
  const close = modal(p ? 'Editar lista' : 'Crear lista',
    el('div', { className: 'grid' }, picker(draft, 'cover'), el('div', { className: 'fields' }, name, desc, el('label', { className: 'check' }, pub, 'Lista pública (la verán tus amigos)'))),
    buttons);
  if (p) buttons.append(el('button', { className: 'chip danger', textContent: 'Borrar lista', onclick() {
    if (this.textContent !== '¿Seguro?') { this.textContent = '¿Seguro?'; return; }
    state.playlists.splice(state.playlists.indexOf(p), 1);
    save(); close(); go('home');
  } }));
  buttons.append(el('button', { className: 'chip', textContent: 'Cancelar', onclick: close }), el('button', { className: 'primary', textContent: 'Guardar', onclick: () => {
    const title = name.value.trim();
    if (!title) return name.focus();
    const data = { name: title, desc: desc.value.trim(), cover: draft.cover, public: pub.checked };
    if (p) Object.assign(p, data); else { p = { ...data, id: crypto.randomUUID(), tracks: [] }; state.playlists.push(p); }
    save(); close();
    go(`list:${state.playlists.indexOf(p)}`);
  } }));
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

/* Vistas */
function pageHeader(o) {
  const art = o.coverNode || el(o.onCover ? 'button' : 'div', { className: 'big', title: o.onCover ? 'Cambiar imagen' : '', onclick: o.onCover }, cover(o.art, o.round ? 'user' : 'note'));
  if (o.round) art.classList.add('round');
  return el('div', { className: 'hdr' }, art, el('div', { className: 'htext' },
    el('small', { textContent: o.kind }),
    el(o.onTitle ? 'button' : 'h1', { className: 'title', textContent: o.title, onclick: o.onTitle }),
    ...(o.desc ? [el('p', { className: 'desc', textContent: o.desc })] : []),
    el('div', { className: 'meta' }, ...o.meta)));
}
function listPage(o) {
  const actions = el('div', { className: 'actions' },
    el('button', { className: 'bigplay', title: 'Reproducir', onclick: () => (o.tracks.length ? playFrom(o.tracks, 0) : toast('La lista está vacía')) }, icon('play')),
    el('button', { className: 'iconbtn', title: 'Aleatorio', onclick: () => {
      if (!o.tracks.length) return toast('La lista está vacía');
      state.shuffle = true;
      $('#shuffle').classList.add('on');
      playFrom(o.tracks, Math.floor(Math.random() * o.tracks.length));
    } }, icon('shuffle')),
    ...(o.extra || []));
  return [pageHeader(o), actions, ...(o.tracks.length ? rows(o.tracks, o.p) : [note(o.empty)])];
}
const libItems = () => [
  { view: 'favorites', title: 'Canciones que te gustan', sub: `Lista • ${state.favorites.length} canciones`, node: el('div', { className: 'cover liked' }, icon('heart')) },
  { view: 'local', title: 'Mi música', sub: `Carpeta • ${state.library.length} canciones`, art: '' },
  ...state.playlists.map((p, i) => ({ view: `list:${i}`, title: p.name, sub: `Lista • ${owner()}`, art: p.cover || p.tracks.find((t) => t.art)?.art })),
];
function renderLibrary() {
  $('#libList').replaceChildren(...libItems().map((o) => {
    const b = el('button', { className: `libitem${state.view === o.view ? ' on' : ''}`, onclick: () => go(o.view) }, o.node || cover(o.art),
      el('div', {}, el('strong', { textContent: o.title }), el('span', { textContent: o.sub })));
    b.dataset.view = o.view;
    return b;
  }));
}
function homeView() {
  const { audius = [], radio = [] } = state.home;
  const tiles = libItems().slice(0, 8).map((o) => el('button', { className: 'tile', onclick: () => go(o.view) }, o.node || cover(o.art), el('span', { textContent: o.title })));
  const nodes = [el('div', { className: 'tiles' }, ...tiles)];
  if (state.recent.length) nodes.push(el('h3', { textContent: 'Reproducciones recientes' }), trackCards(state.recent.slice(0, 15)));
  if (radio.length) nodes.push(el('h3', { textContent: 'Emisoras recomendadas' }), trackCards(radio.slice(0, 15)));
  if (audius.length) nodes.push(el('h3', { textContent: 'Tendencias en Audius' }), trackCards(audius.slice(0, 15)));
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
    el('h3', { textContent: 'YouTube' }),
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
  } else if (v === 'favorites') nodes = listPage({ kind: 'Lista', title: 'Canciones que te gustan', coverNode: el('div', { className: 'big' }, el('div', { className: 'cover liked' }, icon('heart'))), meta: [el('b', { textContent: owner() }), ` • ${state.favorites.length} canciones`], tracks: state.favorites, empty: 'Pulsa ♡ en cualquier canción para guardarla aquí.' });
  else if (v === 'local') nodes = listPage({ kind: 'Carpeta', title: 'Mi música', art: '', meta: [`${state.library.length} canciones`], tracks: state.library, empty: 'Elige la carpeta donde tienes tus MP3, FLAC, M4A, OGG o WAV.',
    extra: [el('button', { className: 'chip', textContent: 'Elegir carpeta', onclick: async () => { state.library = await window.pikafy.pickFolder(); render(); } })] });
  else if (p) nodes = listPage({ kind: p.public !== false ? 'Lista pública' : 'Lista privada', title: p.name, desc: p.desc, art: p.cover || p.tracks.find((t) => t.art)?.art, onCover: () => editPlaylist(p),
    meta: [el('b', { textContent: owner() }), ` • ${p.tracks.length} canciones`], tracks: p.tracks, p, empty: 'Lista vacía. Busca canciones y añádelas con "+ Lista".',
    extra: [el('button', { className: 'chip', textContent: 'Nombre e información', onclick: () => editPlaylist(p) })] });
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
function go(view) {
  state.view = view;
  $('#content').scrollTop = 0;
  document.activeElement?.blur();
  render();
}

paintIcons();
updatePlayButton();
$('#homeBtn').onclick = () => go('home');
$('#queueBtn').onclick = () => go('queue');
$('#create').onclick = () => editPlaylist(null);
$('#avatar').onclick = (e) => {
  e.stopPropagation();
  $('#menuProfile').textContent = online() ? 'Perfil' : 'Iniciar sesión o crear cuenta';
  $('#menuSign').hidden = !online();
  $('#menu').hidden = !$('#menu').hidden;
};
document.addEventListener('click', () => ($('#menu').hidden = true));
$('#menuProfile').onclick = () => (online() ? go('profile') : accountDialog('signin'));
$('#menuSign').onclick = () => logout();
$('#menuSettings').onclick = () => go('settings');
$('#follow').onclick = () => { const t = current(); if (t) toggleFollow(artistName(t), t.art); };
$('#find').onsubmit = (e) => {
  e.preventDefault();
  state.query = $('#find input').value;
  go('search');
  search();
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

window.addEventListener('DOMContentLoaded', async () => {
  const data = await window.pikafy.load();
  for (const k of ['favorites', 'playlists', 'ytKey', 'volume', 'recent', 'profile', 'offsets', 'myLyrics', 'animate', 'avatar', 'following', 'plays', 'cloud', 'sync', 'seen']) if (data[k] !== undefined) state[k] = data[k];
  $('#volume').value = state.volume;
  audio.volume = state.volume / 100;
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
