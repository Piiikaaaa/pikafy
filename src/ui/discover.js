/* Recomendaciones del Inicio: emisoras, "Más como…" y música nueva, a partir de tus artistas (metadatos de Deezer). */
const DISC_TTL = 24 * 3600e3;
const dz = { busy: false, failed: false, tried: 0 };
const recLists = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GENERIC = /^(youtube|various artists|varios artistas|unknown|desconocido|vevo|topic)$/i;
const mainArtist = (name) => {
  const a = String(name || '').replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').split(/\s*(?:,|&| feat\.?| ft\.?| x | y )\s*/i)[0].trim();
  return a.length >= 2 && a.length <= 60 && !GENERIC.test(a) ? a : '';
};
const normName = (s) => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
// Los artistas que más escuchas y guardas (lo reciente pesa más).
function seedArtists(n = 5) {
  const w = new Map(), add = (name, k) => { const a = mainArtist(name); if (a) w.set(a, (w.get(a) || 0) + k); };
  for (const artists of Object.values(state.plays || {})) for (const [a, v] of Object.entries(artists)) add(a, (v.n || 1) * 2);
  for (const t of state.favorites) add(t.artist, 3);
  for (const p of state.playlists) for (const t of p.tracks) add(t.artist, 1);
  for (const t of state.recent.slice(0, 30)) add(t.artist, 1);
  return [...w].sort((a, b) => b[1] - a[1]).slice(0, n).map((x) => x[0]);
}
const dzGet = async (path) => { const r = await window.pikafy.deezer(path); await sleep(120); return r; };
const compactTracks = (list) => (list?.data || []).filter((x) => x?.title && x.artist?.name).map((x) => ({ t: String(x.title).slice(0, 120), a: String(x.artist.name).slice(0, 80), c: /^https:\/\//.test(x.album?.cover_medium || '') ? x.album.cover_medium : '' }));
const compactArtists = (list) => (list?.data || []).filter((x) => x?.id && x.name).map((x) => ({ id: Number(x.id), name: String(x.name).slice(0, 80), pic: /^https:\/\//.test(x.picture_medium || '') ? x.picture_medium : '' }));
async function dzSeed(name) {
  const found = await dzGet(`/search/artist?q=${encodeURIComponent(name)}&limit=5`);
  const list = compactArtists(found);
  const hit = list.find((x) => normName(x.name) === normName(name)) || list[0];
  if (!hit) return null;
  const [rel, top] = [await dzGet(`/artist/${hit.id}/related?limit=12`), await dzGet(`/artist/${hit.id}/top?limit=40`)];
  const related = compactArtists(rel);
  const topT = compactTracks(top);
  if (!topT.length) return null;
  // Emisora: lo mejor del artista mezclado con lo de artistas parecidos.
  const mixes = [];
  for (const r of related.slice(0, 4)) mixes.push(compactTracks(await dzGet(`/artist/${r.id}/top?limit=12`)).slice(0, 8));
  const radio = [], seen = new Set();
  const push = (x) => { const k = normName(`${x.a}${x.t}`); if (!seen.has(k)) { seen.add(k); radio.push(x); } };
  const mine = topT.slice(0, 12);
  for (let i = 0; i < 12; i++) { if (mine[i]) push(mine[i]); for (const m of mixes) if (m[i]) push(m[i]); }
  return { name: hit.name, seed: name, id: hit.id, pic: hit.pic, related, top: topT.slice(0, 25), radio: radio.slice(0, 45) };
}
async function buildDiscover() {
  if (dz.busy) return;
  dz.busy = true; dz.failed = false; dz.tried = Date.now();
  try {
    const names = seedArtists(5);
    const seeds = [];
    for (const n of names) { const s = await dzSeed(n); if (s) seeds.push(s); }
    if (!seeds.length) { dz.failed = names.length > 0; }
    else {
      // Música nueva: lo más escuchado de artistas parecidos que aún no sigues ni tienes.
      const known = new Set([...names, ...state.following.map((f) => f.name), ...state.favorites.map((t) => t.artist)].map(normName));
      const have = new Set([...state.favorites, ...state.playlists.flatMap((p) => p.tracks)].map((t) => normName(`${t.artist}${t.title}`)));
      const cand = [];
      for (const s of seeds) for (const r of s.related.filter((x) => !known.has(normName(x.name))).slice(0, 4)) {
        const tr = compactTracks(await dzGet(`/artist/${r.id}/top?limit=6`)).filter((x) => !have.has(normName(`${x.a}${x.t}`)));
        if (tr.length) cand.push(tr);
      }
      const discover = [];
      for (let i = 0; i < 6; i++) for (const c of cand) if (c[i]) discover.push(c[i]);
      state.disc = { at: Date.now(), seeds, discover: discover.slice(0, 50) };
      window.pikafy.save(state);
    }
  } catch { dz.failed = true; }
  dz.busy = false;
  if (state.view === 'home') setTimeout(renderContent, 0);
}
function discoverReady() {
  if (state.disc && Date.now() - state.disc.at < DISC_TTL) return true;
  if (!dz.busy && !dz.failed && Date.now() - dz.tried > 60000 && seedArtists(1).length) buildDiscover();
  return !!state.disc;
}
const toTracks = (list) => list.map((x) => { const t = pendingTrack({ title: x.t, artist: x.a }); if (x.c) t.art = x.c; return t; });
function openRec(id, kind, title, art, list, sub) {
  recLists.set(id, { kind, title, art, sub, tracks: toTracks(list) });
  go(`rec:${id}`);
}
async function openRelated(r) {
  toast(`Buscando canciones de ${r.name}…`);
  const top = compactTracks(await dzGet(`/artist/${r.id}/top?limit=30`));
  if (!top.length) return toast('No he podido cargar ese artista');
  openRec(`artist${r.id}`, 'Artista', r.name, r.pic, top, 'Sus canciones más escuchadas');
}
const recCard = (title, sub, art, onclick, badge) => {
  const c = card(title, sub, art, onclick);
  if (badge) c.querySelector('.artbox').append(el('span', { className: 'recbadge', textContent: badge }));
  return c;
};
function discoverSections() {
  const out = [];
  const secHead = (title, sub) => el('div', { className: 'sechead recsec' }, el('div', {}, sub ? el('small', { textContent: sub }) : '', el('h3', { textContent: title })), el('span'));
  if (!discoverReady()) {
    if (dz.busy && seedArtists(1).length) out.push(secHead('Preparando tus recomendaciones…', 'Basadas en tus canciones y artistas favoritos'));
    return out;
  }
  const d = state.disc, seeds = d.seeds || [];
  if (!seeds.length) return out;
  out.push(secHead('Emisoras recomendadas', 'Música sin fin basada en tus canciones y artistas favoritos'),
    el('div', { className: 'cards' }, ...seeds.map((s) => recCard(`${s.name}`, `Con ${s.radio.map((x) => x.a).filter((a) => normName(a) !== normName(s.name)).filter((a, i, l) => l.indexOf(a) === i).slice(0, 3).join(', ')} y más`, s.pic,
      () => openRec(`radio${s.id}`, 'Emisora', `Radio de ${s.name}`, s.pic, s.radio, `Con ${s.name} y artistas parecidos`), 'RADIO'))));
  for (const s of seeds.slice(0, 2)) {
    out.push(el('div', { className: 'sechead recsec' }, el('div', { className: 'recartist' }, el('div', { className: 'mini big' }, cover(s.pic, 'user')), el('div', {}, el('small', { textContent: 'Más como' }), el('h3', { textContent: s.name }))), el('span')),
      el('div', { className: 'cards' },
        recCard(`Radio de ${s.name}`, `Con ${s.name} y parecidos`, s.pic, () => openRec(`radio${s.id}`, 'Emisora', `Radio de ${s.name}`, s.pic, s.radio, `Con ${s.name} y artistas parecidos`), 'RADIO'),
        recCard(`Lo mejor de ${s.name}`, 'Sus canciones más escuchadas', s.top.find((x) => x.c)?.c || s.pic, () => openRec(`top${s.id}`, 'Lista', `Lo mejor de ${s.name}`, s.top.find((x) => x.c)?.c || s.pic, s.top, 'Sus canciones más escuchadas')),
        ...s.related.slice(0, 6).map((r) => recCard(r.name, 'Artista', r.pic, () => openRelated(r)))));
  }
  const more = [], used = new Set(seeds.slice(0, 2).flatMap((s) => s.related.map((r) => r.id)));
  for (const s of seeds.slice(2)) for (const r of s.related) if (!used.has(r.id)) { used.add(r.id); more.push(r); }
  if (d.discover?.length || more.length) out.push(secHead('Descubre música nueva', 'Artistas y canciones parecidos a lo que escuchas, que aún no tienes'),
    el('div', { className: 'cards' },
      ...(d.discover?.length ? [recCard('Descubrimiento', `${d.discover.length} canciones nuevas para ti`, d.discover.find((x) => x.c)?.c, () => openRec('discover', 'Mix', 'Descubrimiento', d.discover.find((x) => x.c)?.c, d.discover, 'Canciones de artistas parecidos a los tuyos'), 'MIX')] : []),
      ...more.slice(0, 8).map((r) => recCard(r.name, 'Artista', r.pic, () => openRelated(r)))));
  out.push(el('button', { className: 'linklike recrefresh', textContent: 'Actualizar recomendaciones', onclick: () => { state.disc = null; dz.failed = false; dz.tried = 0; buildDiscover(); renderContent(); } }));
  return out;
}
function recView() {
  const id = state.view.slice(4), r = recLists.get(id);
  if (!r) return [note('Esta lista ya no está disponible. Vuelve al Inicio.')];
  const keep = () => {
    const p = { id: crypto.randomUUID(), name: r.title, desc: r.sub || '', cover: '', public: false, tracks: r.tracks.map((t) => ({ ...t, addedAt: Date.now() })) };
    state.playlists.push(p); save(); go(`list:${state.playlists.indexOf(p)}`);
    toast('Guardada en tus listas (privada)');
  };
  return listPage({ kind: r.kind, title: r.title, art: r.art, round: false, meta: [`${r.tracks.length} canciones • Creada para ti`], tracks: r.tracks, empty: 'No hay canciones.',
    extra: [el('button', { className: 'chip withicon', onclick: keep }, icon('plus'), 'Guardar como lista')] });
}
