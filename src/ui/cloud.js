/* Servicio en línea (Supabase): cuentas, seguidores y listas públicas entre amigos. */
const CLOUD = { url: 'https://hfcqqkythowujaavgkav.supabase.co', key: 'sb_publishable_FHx-HEpMLfpACRza-S-_LQ_QAmxi0Rd' };
const social = { followers: [], following: [], loaded: false, loading: false };
const online = () => !!state.cloud?.refresh;
const UUID = /^[0-9a-f-]{36}$/i;
const fit = (s) => (s && s.length < 149000 ? s : null);

function explain(d) {
  const m = d?.msg || d?.message || d?.error_description || d?.error || '';
  if (d?.code === '23505' || /duplicate key/i.test(m)) return 'Ese nombre ya está en uso.';
  if (/already registered|user_already_exists/i.test(`${m} ${d?.error_code || d?.code}`)) return 'Ese correo ya tiene una cuenta. Pulsa "Ya tengo cuenta".';
  if (/invalid login/i.test(m)) return 'Correo o contraseña incorrectos.';
  if (/at least 6|weak_password/i.test(`${m} ${d?.error_code}`)) return 'La contraseña debe tener al menos 6 caracteres.';
  if (/valid email|invalid.*email|email_address_invalid/i.test(`${m} ${d?.error_code}`)) return 'Ese correo no es válido.';
  if (/rate limit/i.test(m)) return 'Demasiados intentos. Espera unos minutos.';
  return m || 'Error del servicio en línea.';
}

let refreshing = null;
function freshToken() {
  if (state.cloud.exp - Date.now() / 1000 > 60) return Promise.resolve();
  refreshing ||= (async () => {
    try {
      const data = await cloudFetch('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: state.cloud.refresh }, auth: false });
      setSession(data);
    } catch (e) {
      if (e.status >= 400 && e.status < 500) { signOut(true); throw new Error('Tu sesión ha caducado. Vuelve a iniciar sesión.'); }
      throw e;
    } finally { refreshing = null; }
  })();
  return refreshing;
}
async function cloudFetch(path, { method = 'GET', body, headers = {}, auth = true } = {}) {
  const h = { apikey: CLOUD.key, 'Content-Type': 'application/json', ...headers };
  if (auth) {
    if (!online()) throw new Error('Conecta tu cuenta primero.');
    await freshToken();
    h.Authorization = `Bearer ${state.cloud.access}`;
  }
  let r;
  try { r = await fetch(CLOUD.url + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) }); }
  catch { throw new Error('No hay conexión con el servicio en línea.'); }
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch {}
  if (!r.ok) throw Object.assign(new Error(explain(data)), { status: r.status });
  return data;
}
function setSession(d) {
  state.cloud = { access: d.access_token, refresh: d.refresh_token, exp: d.expires_at || Math.floor(Date.now() / 1000) + (d.expires_in || 3600), uid: d.user?.id || state.cloud?.uid, email: d.user?.email || state.cloud?.email };
  window.pikafy.save(state);
}
function signOut(silent) {
  state.cloud = null;
  // Nombre y foto pertenecen a la cuenta: se recuperan al volver a entrar.
  state.profile = ''; state.avatar = '';
  social.followers = []; social.following = []; social.loaded = false;
  lastSig = '';
  window.pikafy.save(state);
  if (!silent) toast('Sesión cerrada');
  render();
  accountDialog('signin');
}
function wipeLibrary() {
  Object.assign(state, { favorites: [], playlists: [], following: [], plays: {}, recent: [], myLyrics: {}, offsets: {}, sync: null, last: null, queue: [], index: -1 });
  idle = false;
  showNow(); updateSide();
  lastSig = ''; libSigSent = '';
}
// Las listas pertenecen a la cuenta: antes de salir se guardan en la nube y se borran de este equipo.
async function logout() {
  try { await syncLibraryOnce(); }
  catch (e) { if (!confirm(`No se pudieron guardar tus últimos cambios en la nube (${e.message}).\n¿Cerrar sesión igualmente? Se perderán en este equipo.`)) return; }
  await stopSharing();
  audio.pause();
  if (typeof yt !== 'undefined') yt?.pauseVideo?.();
  wipeLibrary();
  signOut();
}

/* Perfil */
async function pushProfile() {
  const name = (state.profile || state.cloud.email.split('@')[0]).trim().slice(0, 40);
  try {
    await cloudFetch('/rest/v1/profiles?on_conflict=id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: { id: state.cloud.uid, name, avatar: fit(state.avatar) } });
  } catch (e) { throw Object.assign(e, { needName: /nombre/.test(e.message) }); }
  state.profile = name;
}
async function pullProfile() {
  const [row] = await cloudFetch(`/rest/v1/profiles?select=name,avatar&id=eq.${state.cloud.uid}`);
  if (row) { state.profile = row.name; if (row.avatar) state.avatar = row.avatar; } else await pushProfile();
}
async function authenticate(mode, email, password, name) {
  const data = await cloudFetch(mode === 'signup' ? '/auth/v1/signup' : '/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password }, auth: false });
  if (!data.access_token) throw new Error('Revisa tu correo para confirmar la cuenta y luego pulsa "Ya tengo cuenta".');
  setSession(data);
  state.cloud.email = email;
  if (state.sync && state.sync.uid !== state.cloud.uid) wipeLibrary(); // los datos locales eran de otra cuenta
  social.loaded = false;
  if (mode === 'signup') { state.profile = name; await pushProfile(); } else await pullProfile();
  window.pikafy.save(state);
  await syncLibrary();
  queueSync(true);
}

setInterval(() => queueSync(true), 3 * 60 * 1000); // recoge los cambios hechos en otros equipos

/* Biblioteca en la nube: favoritos, listas, artistas seguidos y escuchas ligados a la cuenta */
const isLocalTrack = (t) => t.source === 'local'; // los archivos de tu carpeta no existen en otros equipos
const YT_KEY = /^[\w-]{20,80}$/;
const libDoc = () => ({
  favorites: state.favorites.filter((t) => !isLocalTrack(t)),
  playlists: state.playlists.map(({ touched, ...p }) => ({ ...p, tracks: p.tracks.filter((t) => !isLocalTrack(t)) })),
  following: state.following, plays: state.plays,
  ytKey: YT_KEY.test(state.ytKey || '') ? state.ytKey : '', // tu clave de YouTube, privada de tu cuenta (para usarla también en el móvil)
});
const libSig = () => JSON.stringify(libDoc());
const libEmpty = () => !state.favorites.length && !state.playlists.length && !state.following.length && !Object.keys(state.plays).length;
const sameTime = (a, b) => !!a && !!b && Date.parse(a) === Date.parse(b);
let libSigSent = '', libBusy = false, libAgain = false, libWarned = false;

function adoptLib(doc, merge) {
  const mine = new Map(state.playlists.map((p) => [p.id, p]));
  const locals = (list) => (list || []).filter(isLocalTrack);
  if (!merge) {
    state.playlists = (doc.playlists || []).map((p) => ({ ...p, tracks: [...p.tracks, ...locals(mine.get(p.id)?.tracks)] }));
    state.favorites = [...(doc.favorites || []), ...locals(state.favorites)];
    state.following = doc.following || [];
    state.plays = doc.plays || {};
    if (YT_KEY.test(doc.ytKey || '')) state.ytKey = doc.ytKey; // la versión más nueva de la cuenta manda
    return;
  }
  // Cambios en dos equipos a la vez: se juntan (la versión de este equipo manda si coincide).
  const ids = new Set(state.playlists.map((p) => p.id));
  state.playlists = [...state.playlists, ...(doc.playlists || []).filter((p) => !ids.has(p.id))];
  const have = new Set(state.favorites.map(key));
  state.favorites = [...state.favorites, ...(doc.favorites || []).filter((t) => !have.has(key(t)))];
  if (!state.ytKey && YT_KEY.test(doc.ytKey || '')) state.ytKey = doc.ytKey;
  const names = new Set(state.following.map((f) => f.name));
  state.following = [...state.following, ...(doc.following || []).filter((f) => !names.has(f.name))];
  for (const [m, artists] of Object.entries(doc.plays || {})) {
    const mm = (state.plays[m] ||= {});
    for (const [a, v] of Object.entries(artists)) if (!mm[a] || mm[a].n < v.n) mm[a] = v;
  }
}
async function syncLibraryOnce() {
  if (!online()) return;
  for (const p of state.playlists) if (!p.id) p.id = crypto.randomUUID();
  const uid = state.cloud.uid;
  const prev = state.sync && state.sync.uid === uid ? state.sync : { uid, at: null, sig: null };
  const [row] = await cloudFetch(`/rest/v1/user_data?select=data,updated_at&owner=eq.${uid}`);
  const dirty = libSig() !== prev.sig;
  let push = !row || dirty, changed = false;
  if (row && !sameTime(row.updated_at, prev.at)) {
    // Otro equipo guardó cambios desde la última vez.
    const merge = prev.at ? dirty : !libEmpty();
    adoptLib(row.data || {}, merge);
    changed = true;
    push = merge;
  }
  if (push) {
    const at = new Date().toISOString();
    await cloudFetch('/rest/v1/user_data?on_conflict=owner', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: { owner: uid, data: libDoc(), updated_at: at } });
    state.sync = { uid, at, sig: libSig() };
  } else state.sync = { uid, at: row.updated_at, sig: libSig() };
  purgeAudius();
  window.pikafy.save(state);
  if (changed) { render(); updateFollow(); }
}
async function syncLibrary() {
  if (libBusy) { libAgain = true; return; }
  libBusy = true;
  try { await syncLibraryOnce(); }
  catch (e) {
    if (!libWarned && !/conexión/.test(e.message)) { libWarned = true; toast(`No se pudieron guardar tus listas en la nube: ${e.message}`); }
  }
  libBusy = false;
  if (libAgain) { libAgain = false; queueSync(); }
}

/* Listas públicas */
let syncTimer, lastSig = '';
function queueSync(now) {
  if (!online()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncLists, now ? 0 : 3000);
}
async function syncLists() {
  if (!online()) return;
  await syncLibrary();
  await syncCollabs();
  let added = false;
  for (const p of state.playlists) if (!p.id) { p.id = crypto.randomUUID(); added = true; }
  const pubs = state.playlists.filter((p) => p.public !== false && !p.collab);
  const rows = pubs.map((p) => ({
    owner: state.cloud.uid, local_id: p.id, name: p.name, descr: p.desc || '', cover: fit(p.cover),
    // Las canciones de tu carpeta no se pueden reproducir en otros equipos.
    tracks: p.tracks.filter((t) => t.source !== 'local').map(({ source, id, title, artist, art, url }) => ({ source, id, title, artist, art: art || null, url: url || null })),
  }));
  const sig = JSON.stringify(rows);
  if (added) window.pikafy.save(state);
  if (sig === lastSig) return;
  try {
    if (rows.length) await cloudFetch('/rest/v1/public_playlists?on_conflict=owner,local_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: rows.map((r) => ({ ...r, updated_at: new Date().toISOString() })) });
    const mine = await cloudFetch(`/rest/v1/public_playlists?select=local_id&owner=eq.${state.cloud.uid}`);
    const keep = new Set(pubs.map((p) => p.id));
    for (const m of mine) if (!keep.has(m.local_id)) await cloudFetch(`/rest/v1/public_playlists?owner=eq.${state.cloud.uid}&local_id=eq.${encodeURIComponent(m.local_id)}`, { method: 'DELETE' });
    lastSig = sig;
  } catch { /* se reintenta en el próximo cambio */ }
}

/* Seguidores */
const profilesById = (ids) => (ids.length ? cloudFetch(`/rest/v1/profiles?select=id,name,avatar&id=in.(${ids.join(',')})`) : []);
async function loadSocial() {
  if (!online() || social.loading) return;
  social.loading = true;
  try {
    const uid = state.cloud.uid;
    const [a, b] = await Promise.all([cloudFetch(`/rest/v1/follows?select=follower&followee=eq.${uid}`), cloudFetch(`/rest/v1/follows?select=followee&follower=eq.${uid}`)]);
    [social.followers, social.following] = await Promise.all([profilesById(a.map((x) => x.follower)), profilesById(b.map((x) => x.followee))]);
    social.loaded = true;
  } catch { social.loaded = true; }
  social.loading = false;
  if (state.view === 'profile') renderContent();
}
const isFollowingUser = (id) => social.following.some((p) => p.id === id);
async function toggleFollowUser(p) {
  try {
    if (isFollowingUser(p.id)) await cloudFetch(`/rest/v1/follows?follower=eq.${state.cloud.uid}&followee=eq.${p.id}`, { method: 'DELETE' });
    else await cloudFetch('/rest/v1/follows', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: { follower: state.cloud.uid, followee: p.id } });
    social.loaded = false; social.loading = false;
    await loadSocial();
    if (state.remote?.id === p.id) await loadRemote(p.id);
    renderContent();
  } catch (e) { toast(e.message); }
}
const userButton = (p) => el('button', { className: 'chip follow', textContent: isFollowingUser(p.id) ? 'Siguiendo' : 'Seguir', onclick: () => toggleFollowUser(p) });
const personCard = (p) => el('div', { className: 'card artist' },
  el('button', { className: 'plain', onclick: () => go(p.id === state.cloud?.uid ? 'profile' : `user:${p.id}`) }, cover(p.avatar, 'user'), el('strong', { textContent: p.name }), el('span', { textContent: 'Perfil' })),
  ...(p.id === state.cloud?.uid ? [] : [userButton(p)]));
async function searchPeople(q) {
  const text = q.replace(/[*,()%]/g, ' ').trim();
  if (!online() || !text) return [];
  const list = await cloudFetch(`/rest/v1/profiles?select=id,name,avatar&name=ilike.${encodeURIComponent(`*${text}*`)}&limit=12`);
  return list.filter((p) => p.id !== state.cloud.uid);
}

/* Perfil de otra persona */
let loadingRemote = '';
async function loadRemote(id) {
  if (!UUID.test(id) || loadingRemote === id) return;
  loadingRemote = id;
  try {
    const [prof, lists, fers, fing] = await Promise.all([
      cloudFetch(`/rest/v1/profiles?select=id,name,avatar&id=eq.${id}`),
      cloudFetch(`/rest/v1/public_playlists?select=local_id,name,descr,cover,tracks&owner=eq.${id}&order=updated_at.desc`),
      cloudFetch(`/rest/v1/follows?select=follower&followee=eq.${id}`),
      cloudFetch(`/rest/v1/follows?select=followee&follower=eq.${id}`),
    ]);
    if (!prof[0]) throw new Error('Ese perfil ya no existe.');
    state.remote = { id, profile: prof[0], lists, followers: fers.length, following: fing.length };
  } catch (e) { state.remote = { id, error: e.message }; }
  loadingRemote = '';
  if (state.view === `user:${id}`) renderContent();
}
function userView() {
  const v = state.view, r = state.remote;
  if (v.startsWith('rlist:')) {
    const l = r?.lists?.[Number(v.slice(6))];
    if (!l) return [note('Lista no disponible.')];
    return listPage({ kind: 'Lista pública', title: l.name, desc: l.descr, art: l.cover || l.tracks.find((t) => t.art)?.art, meta: [el('b', { textContent: r.profile.name }), ` • ${l.tracks.length} canciones`], tracks: l.tracks.filter((t) => t.source !== 'audius'), empty: 'Esta lista está vacía.',
      extra: [el('button', { className: 'chip', textContent: 'Ver perfil', onclick: () => go(`user:${r.id}`) })] });
  }
  const id = v.slice(5);
  if (!r || r.id !== id) { loadRemote(id); return [note('Cargando perfil…')]; }
  if (r.error) return [note(r.error)];
  return [
    pageHeader({ kind: 'Perfil', title: r.profile.name, round: true, art: r.profile.avatar, meta: [`${r.lists.length} listas públicas`, ` • ${r.followers} seguidores • Sigue a ${r.following} usuarios`] }),
    el('div', { className: 'actions' }, userButton(r.profile)),
    el('h3', { textContent: 'Listas públicas' }),
    r.lists.length ? el('div', { className: 'cards' }, ...r.lists.map((l, i) => card(l.name, l.descr || `${l.tracks.length} canciones`, l.cover || l.tracks.find((t) => t.art)?.art, () => go(`rlist:${i}`)))) : note('Todavía no ha publicado listas.'),
  ];
}

/* Actividad de amigos: lo que escuchan quienes sigues y quienes te siguen */
let listenTimer;
const cleanText = (s, n = 200) => (typeof s === 'string' ? s.slice(0, n) : '');
// Lo que llega de otra persona se valida antes de poder reproducirse.
function safeTrack(x) {
  if (!x || !['youtube', 'radio'].includes(x.source) || typeof x.id !== 'string' || !x.id) return null;
  const t = { source: x.source, id: cleanText(x.id, 80), title: cleanText(x.title), artist: cleanText(x.artist), art: /^https:\/\//.test(x.art || '') ? x.art : '' };
  if (x.source === 'radio') { if (!/^https?:\/\//.test(x.url || '')) return null; t.url = x.url; }
  if (x.pending === true && /^q:[a-z0-9]{1,12}$/.test(t.id)) t.pending = true; // canción importada sin buscar aún
  else if (x.source === 'youtube' && !/^[\w-]{11}$/.test(t.id)) return null;
  return t;
}
function publishListening(t) {
  clearTimeout(listenTimer);
  if (!online() || state.share === false || !t || t.source === 'local') return;
  listenTimer = setTimeout(async () => {
    const track = { source: t.source, id: t.id, title: t.title, artist: t.artist, art: t.art || null, url: t.url || null };
    try { await cloudFetch('/rest/v1/listening?on_conflict=owner', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: { owner: state.cloud.uid, track, updated_at: new Date().toISOString() } }); } catch { /* se reintenta con la siguiente canción */ }
  }, 1500);
}
async function stopSharing() {
  clearTimeout(listenTimer);
  try { await cloudFetch(`/rest/v1/listening?owner=eq.${state.cloud.uid}`, { method: 'DELETE' }); } catch {}
}
const ago = (iso) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  return m < 1 ? 'ahora' : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} d`;
};
async function toggleFriends() {
  const panel = $('#friendsPanel');
  if (!panel.hidden) { panel.hidden = true; return; }
  panel.hidden = false;
  const head = el('div', { className: 'fhead', textContent: 'Actividad de amigos' });
  const share = el('label', { className: 'check fshare' }, el('input', { type: 'checkbox', checked: state.share !== false, onchange: (e) => {
    state.share = e.target.checked;
    save();
    if (state.share) publishListening(current()); else stopSharing();
  } }), 'Compartir lo que escucho con mis amigos');
  const show = (...nodes) => panel.replaceChildren(head, ...nodes, share);
  if (!online()) return show(el('p', { textContent: 'Inicia sesión para ver a tus amigos.' }));
  show(el('p', { textContent: 'Cargando…' }));
  try {
    if (!social.loaded) await loadSocial();
    const people = new Map([...social.following, ...social.followers].map((p) => [p.id, p]));
    if (!people.size) return show(el('p', { textContent: 'Sigue a tus amigos (búscalos por su nombre) o espera a que te sigan para ver lo que escuchan.' }));
    const list = await cloudFetch(`/rest/v1/listening?select=owner,track,updated_at&owner=in.(${[...people.keys()].filter((id) => UUID.test(id)).join(',')})&order=updated_at.desc`);
    const items = list.map((r) => ({ p: people.get(r.owner), t: safeTrack(r.track), at: r.updated_at })).filter((x) => x.p && x.t);
    if (!items.length) return show(el('p', { textContent: 'Todavía no hay actividad. Aquí verás lo último que escuchan tus amigos.' }));
    show(...items.map(({ p, t, at }) => el('div', { className: 'frow' },
      el('button', { className: 'fava', title: 'Ver perfil', onclick: () => { panel.hidden = true; go(`user:${p.id}`); } }, cover(p.avatar, 'user')),
      el('button', { className: 'ftext', title: 'Reproducir', onclick: () => { panel.hidden = true; playFrom([t], 0); } },
        el('span', { className: 'fwho' }, el('strong', { textContent: p.name }), el('small', { textContent: ago(at) })),
        el('span', { className: 'ftrack', textContent: `${t.title} • ${t.artist}` })))));
  } catch (e) { show(el('p', { textContent: `No se pudo cargar: ${e.message}` })); }
}

/* Ventana de cuenta */
function accountDialog(startMode) {
  let mode = startMode === 'signup' ? 'signup' : 'signin';
  const email = el('input', { type: 'email', placeholder: 'Correo', autocomplete: 'email' });
  const pass = el('input', { type: 'password', placeholder: 'Contraseña (mínimo 6 caracteres)' });
  const name = el('input', { placeholder: 'Tu nombre (único; lo verán tus amigos)', maxLength: 40, value: state.profile || '' });
  const msg = el('p', { className: 'err' });
  const main = el('button', { className: 'primary' });
  const switcher = el('button', { className: 'linklike' });
  const paint = () => {
    email.hidden = pass.hidden = mode === 'name';
    name.hidden = mode === 'signin';
    switcher.hidden = mode === 'name';
    main.textContent = { signin: 'Entrar', signup: 'Crear cuenta', name: 'Guardar nombre' }[mode];
    switcher.textContent = mode === 'signup' ? 'Ya tengo cuenta' : 'Crear una cuenta nueva';
  };
  const close = modal('Bienvenido a Pikafy',
    el('p', { textContent: 'Para usar Pikafy necesitas una cuenta. Tus listas, favoritos y artistas se guardan en ella y los tendrás en cualquier equipo donde inicies sesión.' }),
    el('div', { className: 'fields' }, email, pass, name), msg, el('div', { className: 'buttons' }, switcher, main));
  $('#modal').onmousedown = null;
  $('#modal').classList.add('locked');
  const done = () => { $('#modal').classList.remove('locked'); close(); };
  switcher.onclick = () => { mode = mode === 'signup' ? 'signin' : 'signup'; msg.textContent = ''; paint(); };
  main.onclick = async () => {
    msg.textContent = '';
    main.disabled = true;
    try {
      if (mode === 'name') { state.profile = name.value.trim(); await pushProfile(); }
      else {
        if (!email.value.trim() || !pass.value) throw new Error('Escribe tu correo y tu contraseña.');
        if (mode === 'signup' && !name.value.trim()) throw new Error('Elige un nombre.');
        await authenticate(mode, email.value.trim(), pass.value, name.value.trim());
      }
      window.pikafy.save(state);
      done(); toast('Conectado'); render(); loadSocial(); whatsNew(); if (state.update && state.offered !== state.update.version) { state.offered = state.update.version; showUpdate(); }
    } catch (e) {
      msg.textContent = e.message;
      if (e.needName) { mode = 'name'; msg.textContent = 'Ese nombre ya está en uso. Elige otro.'; paint(); }
    }
    main.disabled = false;
  };
  paint();
  email.focus();
}

function cloudStart() {
  if (!online()) return;
  queueSync(true);
  loadSocial();
}
