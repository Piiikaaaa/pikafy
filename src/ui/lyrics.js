/* Letras sincronizadas desde LRCLIB (lrclib.net), una base de datos abierta. */
const lyr = { on: true, key: '', lines: [], active: -1, offset: 0, cache: new Map(), userScroll: 0 };

const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// De "Artista - Canción (Video Oficial)" saca el artista y la canción.
function songInfo(t) {
  const clean = (s) => s
    .replace(/[([{][^)\]}]*(official|oficial|video|v[ií]deo|audio|lyric|letra|visuali[sz]er|clip|prod|remaster|4k|hd)[^)\]}]*[)\]}]/gi, ' ')
    .replace(/\|.*$/, '').replace(/\b(official|oficial) (music |lyric )?(video|v[ií]deo|audio)\b/gi, ' ')
    .replace(/\s(ft|feat)\.?\s.*$/i, '').replace(/["“”]/g, '').replace(/\s+/g, ' ').trim();
  let artist = t.artist.replace(/\s*-\s*Topic$|VEVO$/i, '').trim();
  let title = t.title;
  const parts = title.split(/\s[-–—]\s/);
  if (t.source !== 'local' && parts.length > 1) { artist = parts[0]; title = parts.slice(1).join(' - '); }
  return { artist: clean(artist.split(/,|\s[x&]\s/i)[0]), title: clean(title) };
}
function parseLrc(text) {
  const lines = [];
  for (const raw of text.split('\n')) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    const words = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const s of stamps) lines.push({ time: Number(s[1]) * 60 + Number(s[2]), text: words || '• • •' });
  }
  return lines.sort((a, b) => a.time - b.time);
}
// Descarta resultados de otra canción y elige el de duración más parecida.
function pick(list, info, duration) {
  const title = norm(info.title), artist = norm(info.artist);
  const near = (x) => (duration ? Math.abs(x.duration - duration) : 0);
  const matches = list.filter((x) => {
    const name = norm(x.trackName || ''), who = norm(x.artistName || '');
    return name && (name.includes(title) || title.includes(name)) && (!artist || who.includes(artist) || artist.includes(who));
  });
  const best = (l) => l.sort((a, b) => near(a) - near(b))[0];
  return best(matches.filter((x) => x.syncedLyrics)) || best(matches.filter((x) => x.plainLyrics));
}
async function findLyrics(t, duration) {
  const info = songInfo(t);
  if (!info.title) return null;
  const ask = (params) => json(`https://lrclib.net/api/search?${new URLSearchParams(params)}`);
  const first = pick(await ask({ track_name: info.title, artist_name: info.artist }), info, duration);
  return first || pick(await ask({ q: `${info.artist} ${info.title}` }), info, duration) || null;
}

const position = () => (current()?.source === 'youtube' ? yt?.getCurrentTime?.() || 0 : audio.currentTime);
const duration = () => (current()?.source === 'youtube' ? yt?.getDuration?.() || 0 : audio.duration || 0);

function updateSide() {
  const t = current();
  const video = t?.source === 'youtube';
  const words = lyr.on && !!t && t.source !== 'radio';
  $('#video').hidden = !video;
  $('#lyricsPanel').hidden = !words;
  $('#side').hidden = !video && !words;
  $('#lyricsButton').classList.toggle('on', lyr.on);
}
function message(text) {
  lyr.lines = [];
  $('#sync').hidden = true;
  $('#lyrics').replaceChildren(el('p', { textContent: text }));
}
function showLyrics(found) {
  if (!found) return message('No hay letra disponible para esta canción.');
  if (!found.syncedLyrics) {
    message('Esta letra no está sincronizada.');
    $('#lyrics').append(...found.plainLyrics.split('\n').map((text) => el('div', { className: 'line plain', textContent: text })));
    return;
  }
  lyr.lines = parseLrc(found.syncedLyrics);
  lyr.active = -1;
  $('#sync').hidden = false;
  $('#lyrics').replaceChildren(...lyr.lines.map((l) => el('button', { className: 'line', textContent: l.text, onclick: () => {
    const to = Math.max(l.time + lyr.offset, 0);
    if (current().source === 'youtube') yt.seekTo(to, true); else audio.currentTime = to;
    lyr.userScroll = 0;
  } })));
  $('#lyrics').scrollTop = 0;
}
async function tickLyrics() {
  const t = current();
  if (!t || !lyr.on || t.source === 'radio') return;
  if (lyr.key !== key(t)) {
    // Se espera a conocer la duración y el título real.
    if (!duration() || t.title === 'Vídeo del enlace') return;
    const wanted = (lyr.key = key(t));
    lyr.offset = state.offsets[wanted] || 0;
    showOffset();
    message('Buscando la letra…');
    try {
      if (!lyr.cache.has(wanted)) lyr.cache.set(wanted, await findLyrics(t, duration()));
      if (lyr.key === wanted) showLyrics(lyr.cache.get(wanted));
    } catch {
      if (lyr.key === wanted) message('No se pudo conectar con el servicio de letras. Pulsa el botón de letras dos veces para reintentar.');
    }
    return;
  }
  if (!lyr.lines.length) return;
  const now = position() - lyr.offset;
  let i = lyr.lines.findIndex((l) => l.time > now + 0.15);
  i = (i === -1 ? lyr.lines.length : i) - 1;
  if (i === lyr.active) return;
  lyr.active = i;
  const box = $('#lyrics');
  [...box.children].forEach((n, k) => { n.classList.toggle('active', k === i); n.classList.toggle('past', k < i); });
  // Si estás desplazándote a mano, no se mueve durante unos segundos.
  if (Date.now() - lyr.userScroll < 4000) return;
  const line = box.children[Math.max(i, 0)];
  box.scrollTo({ top: line.offsetTop - box.clientHeight * 0.3, behavior: 'smooth' });
}
// Ajuste manual: muchos videoclips tienen una introducción que el disco no tiene.
const showOffset = () => ($('#offset').textContent = `${lyr.offset > 0 ? '+' : ''}${lyr.offset.toFixed(1)} s`);
function nudge(by) {
  lyr.offset = Math.round((lyr.offset + by) * 10) / 10;
  lyr.active = -2;
  state.offsets[lyr.key] = lyr.offset;
  save();
  showOffset();
}
$('#earlier').onclick = () => nudge(-0.5);
$('#later').onclick = () => nudge(0.5);
for (const type of ['wheel', 'pointerdown']) $('#lyrics').addEventListener(type, (e) => { if (!e.target.closest('button')) lyr.userScroll = Date.now(); });
$('#lyricsButton').onclick = () => {
  lyr.on = !lyr.on;
  // Reintenta las que no se encontraron.
  if (!lyr.on) { lyr.cache.delete(lyr.key); lyr.key = ''; }
  updateSide();
};
updateSide();
setInterval(tickLyrics, 200);
