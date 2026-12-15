/* Modo Jam: cola compartida y reproducción sincronizada con amigos (requiere jam.sql). */
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const jamCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
const jamPub = (t) => ({ source: t.source, id: t.id, title: t.title, artist: t.artist, art: t.art || null, url: t.url || null, by: t.by || null, ...(t.pending ? { pending: true } : {}) });
const curPos = () => (current()?.source === 'youtube' ? yt?.getCurrentTime?.() || 0 : audio.currentTime || 0);
const curDur = () => (current()?.source === 'youtube' ? yt?.getDuration?.() || 0 : audio.duration || 0);
const profileCache = new Map();
const jamMissing = (e) => /jam|relation|schema cache|PGRST|function/i.test(e.message);

function jamSnapshot() {
  const q = []; let i = -1;
  state.queue.slice(0, 200).forEach((t, k) => { if (t.source === 'local') return; if (k === state.index) i = q.length; q.push(jamPub(t)); });
  return { v: 1, q, i, playing: isPlaying(), pos: curPos(), at: Date.now(), host: jam.hostName, members: jam.members.map((m) => ({ id: m.id, name: m.name })) };
}
function updateJamUI() {
  $('#jamBtn')?.classList.toggle('on', !!jam.role);
  $('#jamBtn') && ($('#jamBtn').title = jam.role ? 'Jam activa' : 'Jam');
  jam.paint?.();
  renderQueue();
}
function jamReset() {
  clearInterval(jam.timer);
  Object.assign(jam, { role: null, id: null, code: '', hostId: '', hostName: '', members: [], timer: null, last: null, lastPush: 0, curKey: '', memberAt: 0, seenAt: 0, lastAt: 0, syncing: false, busy: false, warned: false, startedAt: 0 });
  if (state.ctx?.kind === 'jam') state.ctx = null;
}
function jamEnded(msg) { jamReset(); if (msg) toast(msg); updateJamUI(); }

async function refreshMembers() {
  const rows = await cloudFetch(`/rest/v1/jam_members?select=member&jam=eq.${jam.id}`);
  const ids = rows.map((r) => r.member).filter((id) => UUID.test(id));
  const need = ids.filter((id) => !profileCache.has(id));
  if (need.length) for (const p of await profilesById(need)) profileCache.set(p.id, { id: p.id, name: cleanText(p.name, 40) || 'Amigo', avatar: p.avatar });
  jam.members = ids.map((id) => profileCache.get(id) || { id, name: 'Amigo' });
  jam.memberAt = Date.now();
}
async function hostTick() {
  if (!jam.role || jam.busy) return;
  jam.busy = true;
  try {
    const adds = await cloudFetch(`/rest/v1/jam_adds?select=id,by,track&jam=eq.${jam.id}&order=id`);
    if (adds.length && adds.some((a) => !jam.members.some((m) => m.id === a.by))) await refreshMembers();
    else if (Date.now() - jam.memberAt > 6000) await refreshMembers();
    if (adds.length) {
      const names = new Map(jam.members.map((m) => [m.id, m.name]));
      let n = 0;
      for (const a of adds) {
        const t = safeTrack(a.track);
        if (!t || !names.has(a.by)) continue;
        t.by = names.get(a.by); t.addedAt = Date.now();
        if (state.queue.length < 300) { state.queue.push(t); n++; }
      }
      await cloudFetch(`/rest/v1/jam_adds?jam=eq.${jam.id}&id=in.(${adds.map((a) => Number(a.id)).join(',')})`, { method: 'DELETE' });
      if (n && !current() && state.queue.length) { state.index = Math.max(0, state.index); start(); }
      renderQueue();
    }
    // Música relacionada cuando se acaba la cola (la misma que se usa fuera de la Jam).
    const c = current();
    if (c && state.queue.length - state.index <= 1 && jam.fillKey !== key(c)) { jam.fillKey = key(c); fillRelated(c); }
    const snap = jamSnapshot();
    const sig = JSON.stringify([snap.q.map((t) => `${t.source}:${t.id}`), snap.i, snap.playing, snap.members.map((m) => m.id)]);
    const last = jam.last, now = Date.now();
    const expected = last ? last.pos + (last.playing ? (now - last.at) / 1000 : 0) : 0;
    if (!last || sig !== last.sig || Math.abs(snap.pos - expected) > 1.5 || now - jam.lastPush > 8000) {
      const rows = await cloudFetch(`/rest/v1/jams?id=eq.${jam.id}`, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: { state: snap } });
      if (!rows.length) { jam.busy = false; return jamEnded('La Jam se ha cerrado.'); }
      jam.last = { ...snap, sig }; jam.lastPush = now;
    }
    if (jam.paintKey !== sig) { jam.paintKey = sig; jam.paint?.(); }
  } catch { /* sin conexión: se reintenta en 2 s */ }
  jam.busy = false;
}
function jamTarget(s, now = Date.now()) { return s.playing ? s.pos + Math.max(0, now - s.at) / 1000 : s.pos; }
function jamPlayerSync(s) {
  const c = current();
  if (!c || key(c) !== jam.curKey || Date.now() - jam.startedAt < 2500) return;
  const playing = isPlaying(), live = c.source === 'radio';
  const want = jamTarget(s);
  if (s.playing && !playing) {
    if (document.hidden) return; // minimizada, YouTube no suena sin verse
    if (c.source === 'youtube') yt?.playVideo?.(); else audio.play().catch(() => {});
  } else if (!s.playing && playing) { if (c.source === 'youtube') yt?.pauseVideo?.(); else audio.pause(); }
  if (live || !(curDur() > 0)) return;
  if (Math.abs(curPos() - want) > 2.5) { if (c.source === 'youtube') yt?.seekTo?.(Math.min(want, curDur() - 1), true); else audio.currentTime = Math.min(want, curDur() - 1); }
}
function applyJam(row) {
  const s = row.state;
  if (!s || s.v !== 1 || !Array.isArray(s.q)) return;
  jam.hostId = row.host; jam.hostName = cleanText(s.host, 40) || jam.hostName || 'Anfitrión';
  jam.members = (Array.isArray(s.members) ? s.members : []).slice(0, 30).map((m) => ({ id: UUID.test(m?.id) ? m.id : '', name: cleanText(m?.name, 40) || 'Amigo' }));
  if (s.at !== jam.lastAt) { jam.lastAt = s.at; jam.seenAt = Date.now(); jam.warned = false; }
  else if (Date.now() - jam.seenAt > 240000) return jamEnded('El anfitrión se ha desconectado: sales de la Jam.');
  else if (Date.now() - jam.seenAt > 60000 && !jam.warned) { jam.warned = true; toast('El anfitrión no responde…'); }
  const q = []; let i = -1;
  s.q.slice(0, 200).forEach((x, k) => { const t = safeTrack(x); if (!t) return; t.by = cleanText(x?.by, 40) || undefined; if (k === s.i) i = q.length; q.push(t); });
  const cur = q[i], ck = cur ? key(cur) : '';
  jam.syncing = true;
  state.queue = q; state.index = i; state.ctx = { kind: 'jam', name: `Jam de ${jam.hostName}` };
  if (ck && ck !== jam.curKey && !cur.pending) { jam.curKey = ck; jam.startedAt = Date.now(); failures = 0; start(); }
  else renderQueue();
  jam.syncing = false;
  jamPlayerSync(s);
  const sig = JSON.stringify([jam.hostName, jam.members.map((m) => m.id)]);
  if (jam.paintKey !== sig) { jam.paintKey = sig; jam.paint?.(); }
}
async function guestTick() {
  if (jam.role !== 'guest' || jam.busy) return;
  jam.busy = true;
  try {
    const rows = await cloudFetch(`/rest/v1/jams?select=host,state&id=eq.${jam.id}`);
    jam.busy = false;
    if (!rows.length) return jamEnded('La Jam ha terminado, o el anfitrión te ha quitado.');
    applyJam(rows[0]);
  } catch { jam.busy = false; /* sin conexión: se reintenta */ }
}

async function jamStart() {
  if (!online()) return accountDialog('signin');
  const uid = state.cloud.uid;
  try {
    await cloudFetch(`/rest/v1/jams?host=eq.${uid}`, { method: 'DELETE' }); // restos de una Jam anterior
    const id = crypto.randomUUID();
    let code = '';
    for (let n = 0; n < 6 && !code; n++) {
      const c = jamCode();
      try { await cloudFetch('/rest/v1/jams', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: { id, host: uid, code: c, state: {} } }); code = c; }
      catch (e) { if (e.status !== 409 && !/duplicate|ya está/i.test(e.message)) throw e; }
    }
    if (!code) throw new Error('No se pudo crear el código. Inténtalo otra vez.');
    jamReset();
    Object.assign(jam, { role: 'host', id, code, hostId: uid, hostName: state.profile || 'Anfitrión', members: [], seenAt: Date.now() });
    jam.timer = setInterval(hostTick, 2000);
    await hostTick();
    updateJamUI();
    toast('Jam iniciada. Pasa el código a tus amigos.');
  } catch (e) { toast(jamMissing(e) ? 'Falta activar la Jam en tu Supabase: ejecuta jam.sql (ver LEEME).' : `No se pudo: ${e.message}`); }
}
async function jamJoin(code) {
  if (!online()) return accountDialog('signin');
  try {
    const id = await cloudFetch('/rest/v1/rpc/jam_join', { method: 'POST', body: { p_code: code.trim().toUpperCase() } });
    if (!UUID.test(id || '')) throw new Error('Respuesta no válida.');
    jamReset();
    Object.assign(jam, { role: 'guest', id, code: code.trim().toUpperCase(), seenAt: Date.now() });
    jam.timer = setInterval(guestTick, 2000);
    await guestTick();
    if (!jam.role) return;
    updateJamUI();
    toast(`Te has unido a la Jam de ${jam.hostName}`);
  } catch (e) { jamReset(); toast(jamMissing(e) && !/Jam|código|amigos|llena/.test(e.message) ? 'Falta activar la Jam en tu Supabase: ejecuta jam.sql (ver LEEME).' : e.message); }
}
async function jamLeave() {
  const was = { role: jam.role, id: jam.id }, uid = state.cloud?.uid;
  jamEnded('');
  try {
    if (was.role === 'host') await cloudFetch(`/rest/v1/jams?id=eq.${was.id}`, { method: 'DELETE' });
    else await cloudFetch(`/rest/v1/jam_members?jam=eq.${was.id}&member=eq.${uid}`, { method: 'DELETE' });
  } catch { /* si no hay conexión, la Jam caduca sola */ }
  toast(was.role === 'host' ? 'Has cerrado la Jam' : 'Has salido de la Jam');
}
async function jamKick(m) {
  try { await cloudFetch(`/rest/v1/jam_members?jam=eq.${jam.id}&member=eq.${m.id}`, { method: 'DELETE' }); jam.members = jam.members.filter((x) => x.id !== m.id); jam.paint?.(); }
  catch (e) { toast(e.message); }
}
// Un invitado no controla la reproducción: sus canciones se envían al anfitrión.
async function jamAddTracks(tracks) {
  const list = tracks.filter((t) => t && t.source !== 'local' && !t.pending).slice(0, 20);
  if (!list.length) return toast('Esa canción no se puede añadir a la Jam');
  try {
    for (const t of list) await cloudFetch('/rest/v1/jam_adds', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: { jam: jam.id, by: state.cloud.uid, track: jamPub(t) } });
    toast(list.length === 1 ? 'Añadida a la Jam' : `${list.length} canciones añadidas a la Jam`);
  } catch (e) { toast(`No se pudo añadir: ${e.message}`); }
}

function jamDialog() {
  const body = el('div', { className: 'jambody' });
  const close = sheet('Jam', body);
  const person = (m, kick) => el('div', { className: 'jamperson' }, el('div', { className: 'mini' }, cover(m.avatar || profileCache.get(m.id)?.avatar, 'user')), el('strong', { textContent: m.name }), ...(kick ? [el('button', { className: 'chip', textContent: 'Quitar', onclick: () => jamKick(m) })] : []));
  const paint = () => {
    if ($('#modal').hidden || !body.isConnected) { jam.paint = null; return; }
    if (!jam.role) {
      const code = el('input', { placeholder: 'ABC123', maxLength: 6, className: 'jamcode', autocomplete: 'off', spellcheck: false });
      const join = async () => { if (code.value.length < 6) return code.focus(); await jamJoin(code.value); paint(); };
      code.oninput = () => { code.value = code.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); };
      code.onkeydown = (e) => { if (e.key === 'Enter') join(); };
      body.replaceChildren(
        el('div', { className: 'jamhero' }, el('div', { className: 'jamicon' }, icon('jam')), el('p', { textContent: 'Una cola compartida donde todos añaden canciones y todos escucháis lo mismo a la vez.' })),
        el('div', { className: 'jamcard' }, el('h3', { textContent: 'Iniciar una Jam' }), el('p', { textContent: 'Tú controlas la reproducción y recibes un código para tus amigos.' }),
          el('button', { className: 'primary save', textContent: 'Iniciar una Jam', onclick: async () => { await jamStart(); paint(); } })),
        el('div', { className: 'jamor' }, el('span', { textContent: 'o' })),
        el('div', { className: 'jamcard' }, el('h3', { textContent: 'Unirme con un código' }), el('p', { textContent: 'Solo puedes unirte a la Jam de un amigo.' }),
          el('div', { className: 'jamjoin' }, code, el('button', { className: 'primary save', textContent: 'Unirme', onclick: join }))));
      return;
    }
    const host = jam.role === 'host';
    const people = [person({ name: host ? `${jam.hostName} (tú, anfitrión)` : `${jam.hostName} (anfitrión)`, avatar: host ? state.avatar : undefined }), ...jam.members.filter((m) => host || m.name !== jam.hostName).map((m) => person(m, host && !!m.id))];
    body.replaceChildren(
      el('p', { className: 'jamlead', textContent: host ? 'Controlas la reproducción y quién participa. Los demás añaden canciones a la cola.' : 'Puedes añadir canciones a la cola. El anfitrión controla la reproducción.' }),
      ...(host ? [el('div', { className: 'jamcodebox' }, el('div', {}, el('small', { textContent: 'Código de la Jam' }), el('span', { className: 'jamcodebig', textContent: jam.code })), el('button', { className: 'chip', textContent: 'Copiar', onclick: async () => { try { await navigator.clipboard.writeText(jam.code); toast('Código copiado'); } catch { toast(jam.code); } } }))] : []),
      el('div', { className: 'jamcard' }, el('h3', { textContent: `Participantes · ${people.length}` }), el('div', { className: 'jampeople' }, ...people)),
      el('button', { className: 'jamleave', textContent: host ? 'Cerrar la Jam para todos' : 'Salir de la Jam', onclick: async () => { await jamLeave(); paint(); } }));
  };
  jam.paint = paint;
  paint();
}
