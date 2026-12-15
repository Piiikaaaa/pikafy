/* Compartir listas con un código y listas colaborativas entre amigos (requiere colaborar-listas.sql). */
const CODE_PREFIX = 'pikafy1:';
const b64 = {
  enc: (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); },
  dec: (str) => Uint8Array.from(atob(str.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)),
};
async function pipeBytes(bytes, stream, max) {
  const out = []; let size = 0;
  const w = stream.writable.getWriter();
  w.write(bytes).catch(() => {}); w.close().catch(() => {});
  const r = stream.readable.getReader();
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    size += value.length;
    if (max && size > max) { r.cancel().catch(() => {}); throw new Error('demasiado grande'); }
    out.push(value);
  }
  const all = new Uint8Array(size); let o = 0;
  for (const c of out) { all.set(c, o); o += c.length; }
  return all;
}
const shareable = (tracks) => tracks.filter((t) => t.source !== 'local');
async function makeCode(name, desc, tracks) {
  const doc = { v: 1, n: name, d: desc || '', t: shareable(tracks).map((t) => [t.source, t.id, t.title, t.artist, t.art || '', t.url || '', t.pending ? 1 : 0]) };
  const bytes = await pipeBytes(new TextEncoder().encode(JSON.stringify(doc)), new CompressionStream('deflate-raw'));
  return CODE_PREFIX + b64.enc(bytes);
}
// Lo que llega en un código es de otra persona: se valida cada canción antes de guardarla.
async function readCode(text) {
  const code = text.trim();
  if (!code.startsWith(CODE_PREFIX) || code.length > 3e6) throw new Error('Ese código no es de Pikafy.');
  let doc;
  try { doc = JSON.parse(new TextDecoder().decode(await pipeBytes(b64.dec(code.slice(CODE_PREFIX.length)), new DecompressionStream('deflate-raw'), 6e6))); }
  catch { throw new Error('El código está incompleto o dañado.'); }
  if (doc?.v !== 1 || !Array.isArray(doc.t)) throw new Error('Versión de código no compatible.');
  const tracks = doc.t.slice(0, 3000).map((a) => (Array.isArray(a) ? safeTrack({ source: a[0], id: a[1], title: a[2], artist: a[3], art: a[4], url: a[5], pending: a[6] === 1 }) : null)).filter(Boolean);
  if (!tracks.length) throw new Error('El código no contiene canciones.');
  return { name: cleanText(doc.n, 80) || 'Lista compartida', desc: cleanText(doc.d, 300), tracks };
}
async function copyCode(name, desc, tracks) {
  if (!shareable(tracks).length) return toast('No hay canciones que se puedan compartir');
  const code = await makeCode(name, desc, tracks);
  try { await navigator.clipboard.writeText(code); toast('Código copiado. Pásaselo a tu amigo para que lo pegue en Importar lista.'); }
  catch {
    const box = el('textarea', { rows: 6, readOnly: true, value: code });
    const close = sheet('Código de la lista', el('p', { textContent: 'Copia este código y pásaselo a tu amigo.' }), box, el('div', { className: 'sheetfoot' }, el('span'), el('button', { className: 'primary save', textContent: 'Listo', onclick: () => close() })));
    box.select();
  }
}
function codeImportDialog() {
  const box = el('textarea', { rows: 6, placeholder: 'Pega aquí el código (empieza por pikafy1:)', maxLength: 3000000 });
  const err = el('p', { className: 'err' });
  const close = sheet('Importar con código', box, err, el('div', { className: 'sheetfoot' }, el('span'), el('button', { className: 'primary save', textContent: 'Importar', onclick: async () => {
    try {
      const l = await readCode(box.value);
      const p = { id: crypto.randomUUID(), name: l.name, desc: l.desc, cover: '', public: false, tracks: l.tracks.map((t) => ({ ...t, addedAt: Date.now() })) };
      state.playlists.push(p); save(); close();
      go(`list:${state.playlists.indexOf(p)}`);
      toast(`«${p.name}» importada (${p.tracks.length} canciones). Es privada.`);
    } catch (e) { err.textContent = e.message; }
  } })));
  box.focus();
}

/* ---------- Listas colaborativas ---------- */
const isCollabOwner = (p) => !p.collab || p.collab.owner === state.cloud?.uid;
const collabGone = new Set();
const collabTracks = (p) => shareable(p.tracks).map((t) => ({ source: t.source, id: t.id, title: t.title, artist: t.artist, art: t.art || null, url: t.url || null, addedAt: t.addedAt || null, ...(t.pending ? { pending: true } : {}) }));
const safeCover = (c) => (typeof c === 'string' && c.length < 149000 && /^(https:\/\/|data:image\/(png|jpeg|webp|gif);base64,)/.test(c) ? c : '');
function incomingTracks(raw) {
  return (Array.isArray(raw) ? raw : []).slice(0, 5000).map((x) => { const t = safeTrack(x); if (t) t.addedAt = Number.isFinite(x.addedAt) ? x.addedAt : Date.now(); return t; }).filter(Boolean);
}
const metaSig = (p) => JSON.stringify([p.name, p.desc || '', p.cover || '']);
const COLLAB_COLS = 'id,owner,name,descr,cover,tracks,updated_at';
async function ensureCollab(p) {
  if (p.collab) return;
  if (!UUID.test(p.id || '')) p.id = crypto.randomUUID();
  const [row] = await cloudFetch('/rest/v1/collab_lists', { method: 'POST', headers: { Prefer: 'return=representation' }, body: { id: p.id, owner: state.cloud.uid, name: p.name, descr: p.desc || '', cover: fit(p.cover), tracks: collabTracks(p) } });
  p.collab = { id: p.id, owner: state.cloud.uid, at: row.updated_at, base: shareable(p.tracks).map(key), meta: metaSig(p) };
  p.public = false;
  save();
}
// Junta mis cambios con los del servidor sin perder lo que añadió o quitó cada persona.
async function mergeCollab(p, r) {
  const c = p.collab, notLocal = (t) => t.source !== 'local';
  const local = p.tracks.filter(notLocal), locals = p.tracks.filter((t) => !notLocal(t));
  const base = new Set(c.base || []), lk = new Set(local.map(key));
  const server = incomingTracks(r.tracks), sk = new Set(server.map(key));
  const dirtyTracks = [...lk].some((k) => !base.has(k)) || [...base].some((k) => !lk.has(k));
  const dirtyMeta = c.meta !== undefined && metaSig(p) !== c.meta;
  if (r.updated_at === c.at && !dirtyTracks && !dirtyMeta) return false;
  const removed = new Set([...base].filter((k) => !lk.has(k)));
  const merged = server.filter((t) => !removed.has(key(t)));
  for (const t of local) if (!base.has(key(t)) && !sk.has(key(t))) merged.push(t);
  const serverCover = safeCover(r.cover);
  const meta = dirtyMeta ? { name: p.name, desc: p.desc || '', cover: p.cover || '' } : { name: cleanText(r.name, 80) || p.name, desc: cleanText(r.descr, 300), cover: serverCover };
  const sameAsServer = merged.length === server.length && merged.every((t, i) => key(t) === key(server[i]));
  let at = r.updated_at;
  if (!sameAsServer || dirtyMeta) {
    const rows = await cloudFetch(`/rest/v1/collab_lists?id=eq.${c.id}&updated_at=eq.${encodeURIComponent(r.updated_at)}`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: { name: meta.name, descr: meta.desc, cover: fit(meta.cover) || null, tracks: merged.map((t) => ({ source: t.source, id: t.id, title: t.title, artist: t.artist, art: t.art || null, url: t.url || null, addedAt: t.addedAt || null, ...(t.pending ? { pending: true } : {}) })) } });
    if (!rows.length) return 'retry'; // otra persona guardó justo antes: se vuelve a intentar
    at = rows[0].updated_at;
  }
  p.tracks = [...merged, ...locals];
  Object.assign(p, { name: meta.name, desc: meta.desc, cover: meta.cover });
  c.at = at; c.base = merged.map(key); c.meta = metaSig(p);
  return true;
}
let collabBusy = false;
async function syncCollabs() {
  if (!online() || collabBusy) return;
  collabBusy = true;
  let changed = false, retry = false;
  try {
    const uid = state.cloud.uid;
    const rows = await cloudFetch(`/rest/v1/collab_lists?select=${COLLAB_COLS}`);
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const p of [...state.playlists]) {
      if (!p.collab) continue;
      const r = byId.get(p.collab.id);
      if (!r) {
        if (p.collab.owner === uid) delete p.collab;
        else { state.playlists.splice(state.playlists.indexOf(p), 1); toast(`Ya no colaboras en «${p.name}»`); }
        changed = true; continue;
      }
      const res = await mergeCollab(p, r);
      if (res === 'retry') retry = true; else if (res) changed = true;
    }
    const newRows = rows.filter((r) => !collabGone.has(r.id) && UUID.test(r.id) && !state.playlists.some((p) => p.id === r.id));
    if (newRows.length) {
      const names = new Map((await profilesById([...new Set(newRows.map((r) => r.owner).filter((id) => UUID.test(id)))]).catch(() => [])).map((x) => [x.id, x.name]));
      for (const r of newRows) {
        const tracks = incomingTracks(r.tracks);
        state.playlists.push({ id: r.id, name: cleanText(r.name, 80) || 'Lista colaborativa', desc: cleanText(r.descr, 300), cover: safeCover(r.cover), public: false, tracks, collab: { id: r.id, owner: r.owner, by: names.get(r.owner) || '', at: r.updated_at, base: tracks.map(key), meta: undefined } });
        const q = state.playlists[state.playlists.length - 1]; q.collab.meta = metaSig(q);
        toast(`${names.get(r.owner) || 'Un amigo'} te ha añadido a la lista «${q.name}»`);
        changed = true;
      }
    }
  } catch { /* sin conexión: se reintenta en el próximo ciclo */ }
  collabBusy = false;
  if (changed) { window.pikafy.save(state); render(); }
  if (retry) setTimeout(() => queueSync(true), 1500);
}
// Dejar una lista colaborativa (o borrarla si eres el dueño).
async function leaveCollab(p) {
  const uid = state.cloud.uid;
  collabGone.add(p.collab.id);
  try {
    if (p.collab.owner === uid) await cloudFetch(`/rest/v1/collab_lists?id=eq.${p.collab.id}`, { method: 'DELETE' });
    else await cloudFetch(`/rest/v1/collab_members?list=eq.${p.collab.id}&member=eq.${uid}`, { method: 'DELETE' });
  } catch (e) { collabGone.delete(p.collab.id); throw e; }
}
async function inviteDialog(p) {
  if (!online()) return accountDialog('signin');
  const list = el('div', { className: 'addresults' }, note('Cargando amigos…'));
  const close = sheet('Invitar a colaboradores',
    el('p', { textContent: 'Tus amigos (los que sigues o te siguen) podrán añadir y quitar canciones en esta lista. La lista pasa a ser privada para el resto.' }),
    list, el('div', { className: 'sheetfoot' }, el('span'), el('button', { className: 'primary save', textContent: 'Listo', onclick: () => close() })));
  try {
    await ensureCollab(p);
    if (!social.loaded) await loadSocial();
    const people = new Map([...social.following, ...social.followers].filter((x) => UUID.test(x.id)).map((x) => [x.id, x]));
    const members = new Set((await cloudFetch(`/rest/v1/collab_members?select=member&list=eq.${p.collab.id}`)).map((m) => m.member));
    if (!people.size) return list.replaceChildren(note('Aún no tienes amigos. Sigue a alguien desde la búsqueda para poder invitarle.'));
    list.replaceChildren(...[...people.values()].map((x) => {
      const btn = el('button', { className: 'chip' });
      const paint = () => { btn.textContent = members.has(x.id) ? 'Quitar' : 'Invitar'; btn.classList.toggle('on', members.has(x.id)); };
      paint();
      btn.onclick = async () => {
        btn.disabled = true;
        try {
          if (members.has(x.id)) { await cloudFetch(`/rest/v1/collab_members?list=eq.${p.collab.id}&member=eq.${x.id}`, { method: 'DELETE' }); members.delete(x.id); }
          else { await cloudFetch('/rest/v1/collab_members', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: { list: p.collab.id, owner: state.cloud.uid, member: x.id } }); members.add(x.id); }
        } catch (e) { toast(e.message); }
        btn.disabled = false; paint();
      };
      return el('div', { className: 'addrow' }, el('div', { className: 'mini' }, cover(x.avatar, 'user')), el('div', { className: 'text' }, el('strong', { textContent: x.name })), btn);
    }));
    renderContent(); renderLibrary();
  } catch (e) {
    list.replaceChildren(note(/collab_|relation|schema cache|PGRST/i.test(e.message) ? 'Falta activar las listas colaborativas en tu Supabase: ejecuta colaborar-listas.sql (ver LEEME).' : `No se pudo: ${e.message}`));
  }
}
