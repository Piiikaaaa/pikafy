/* Letras sincronizadas desde LRCLIB (lrclib.net), una base de datos abierta. */
const lyr = { on: true, key: '', lines: [], active: -1, offset: 0, cache: new Map(), userScroll: 0, plain: false, editing: false };

const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// De "Artista - Canción (Video Oficial)" saca el artista y la canción.
const clean = (s) => s
  .replace(/[([{【][^)\]}】]*(official|oficial|video|v[ií]deo|audio|lyric|letra|visuali[sz]er|clip|prod|remaster|4k|hd|estreno)[^)\]}】]*[)\]}】]/gi, ' ')
  .replace(/\b(official|oficial) (music |lyric )?(video|v[ií]deo|audio)\b|\b(v[ií]deo|audio|videoclip) oficial\b/gi, ' ')
  .replace(/#\S+|\p{Extended_Pictographic}/gu, ' ')
  .replace(/[([]\s*(ft|feat)\.?\s[^)\]]*[)\]]/gi, ' ').replace(/\s(ft|feat)\.?\s.*$/i, '')
  .replace(/["“”«»]/g, '').replace(/\s+/g, ' ').trim();
const firstArtist = (s) => clean(s.split(/,|\s[x&]\s/i)[0]);
function songInfo(t) {
  let artist = t.artist.replace(/\s*-\s*Topic$|VEVO$/i, '').trim();
  let title = t.title.split(/\s(?:\||\/\/)\s/)[0];
  const parts = title.split(/\s[-–—]\s/);
  if (t.source !== 'local' && parts.length > 1) { artist = parts[0]; title = parts.slice(1).join(' - '); }
  return { artist: firstArtist(artist), title: clean(title) };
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
const askLyrics = (params) => json(`https://lrclib.net/api/search?${new URLSearchParams(params)}`);

// Puntúa un resultado; devuelve -1 si parece otra canción.
function score(x, info, duration) {
  const name = norm(clean(x.trackName || '')), who = norm(x.artistName || '');
  const title = norm(info.title), artist = norm(info.artist);
  if (!name || !title || !(x.syncedLyrics || x.plainLyrics)) return -1;
  const sameTitle = name === title;
  if (!sameTitle && !(` ${name} `.includes(` ${title} `) || ` ${title} `.includes(` ${name} `))) return -1;
  const sameArtist = !!artist && !!who && (who.includes(artist) || artist.includes(who));
  const gap = duration && x.duration ? Math.abs(x.duration - duration) : 60;
  // Sin coincidir el artista, solo vale el mismo título con casi la misma duración.
  if (!sameArtist && !(sameTitle && gap <= 4)) return -1;
  return (x.syncedLyrics ? 1000 : 0) + (sameArtist ? 200 : 0) + (sameTitle ? 100 : 0) - Math.min(gap, 90);
}
async function findLyrics(t, duration) {
  const info = songInfo(t);
  if (!info.title) return null;
  const guesses = [info];
  // Algunos vídeos se titulan "Canción - Artista".
  if (t.source !== 'local' && /\s[-–—]\s/.test(t.title)) guesses.push({ artist: firstArtist(info.title), title: info.artist });
  const queries = [
    ...guesses.map((g) => ({ track_name: g.title, artist_name: g.artist })),
    { q: `${info.artist} ${info.title}` },
    { track_name: info.title },
  ];
  let best = null, points = -1, answered = false, error;
  for (const query of queries) {
    try {
      for (const x of await askLyrics(query)) {
        for (const g of guesses) {
          const p = score(x, g, duration);
          if (p > points) { best = x; points = p; }
        }
      }
      answered = true;
    } catch (e) { error = e; }
    if (best?.syncedLyrics) break;
  }
  if (!answered) throw error;
  return best;
}

const position = () => (current()?.source === 'youtube' ? yt?.getCurrentTime?.() || 0 : audio.currentTime);
const duration = () => (current()?.source === 'youtube' ? yt?.getDuration?.() || 0 : audio.duration || 0);

function updateSide() {
  const t = current();
  const video = t?.source === 'youtube';
  const words = lyr.on && !!t && t.source !== 'radio';
  $('#video').hidden = !video;
  $('#captions').hidden = !video;
  $('#lyricsPanel').hidden = !words;
  $('#side').hidden = !video && !words;
  $('#lyricsButton').classList.toggle('on', lyr.on);
}
function message(text) {
  lyr.lines = [];
  lyr.plain = false;
  $('#sync').hidden = true;
  $('#lyrics').replaceChildren(el('p', { textContent: text }));
}
// Los subtítulos los dibuja el propio reproductor de YouTube sobre el vídeo.
function captions(on) {
  if (current()?.source !== 'youtube') return;
  try {
    if (on) { yt?.loadModule?.('captions'); yt?.setOption?.('captions', 'reload', true); }
    else yt?.unloadModule?.('captions');
  } catch {}
  $('#captions').classList.toggle('on', on);
  lyr.captions = on;
}
const action = (text, onclick) => el('button', { className: 'chip', textContent: text, onclick });
function showLyrics(found) {
  lyr.editing = false;
  const synced = found?.syncedLyrics ? parseLrc(found.syncedLyrics) : [];
  const words = synced.length || found?.plainLyrics;
  captions(!words);
  $('#lyrics').scrollTop = 0;
  if (!words) {
    if (found?.instrumental) return message('Esta canción es instrumental.');
    message(current()?.source === 'youtube' ? 'No he encontrado la letra. He activado los subtítulos en el vídeo, por si tiene.' : 'No he encontrado la letra de esta canción.');
    $('#lyrics').append(action('Buscar o pegar la letra', openEditor));
    return;
  }
  if (!synced.length) {
    message('Letra sin tiempos: el avance es aproximado.');
    lyr.plain = true;
    $('#lyrics').append(...found.plainLyrics.split('\n').map((text) => el('div', { className: 'line plain', textContent: text })));
    return;
  }
  lyr.plain = false;
  lyr.lines = synced;
  lyr.active = -1;
  $('#sync').hidden = false;
  $('#lyrics').replaceChildren(...lyr.lines.map((l) => el('button', { className: 'line', textContent: l.text, onclick: () => {
    const to = Math.max(l.time + lyr.offset, 0);
    if (current().source === 'youtube') yt.seekTo(to, true); else audio.currentTime = to;
    lyr.userScroll = 0;
  } })));
}
// La letra elegida a mano se guarda y tiene prioridad.
function useLyrics(found) {
  state.myLyrics[lyr.key] = { syncedLyrics: found.syncedLyrics || null, plainLyrics: found.plainLyrics || null };
  save();
  showLyrics(found);
}
function openEditor() {
  const t = current();
  if (!t || !lyr.key) return;
  const wanted = lyr.key;
  const info = songInfo(t);
  message('Busca por artista y canción:');
  lyr.editing = true;
  const input = el('input', { value: `${info.artist} ${info.title}`.trim() });
  const results = el('div');
  const form = el('form', { onsubmit: async (e) => {
    e.preventDefault();
    results.replaceChildren(el('p', { textContent: 'Buscando…' }));
    try {
      const list = (await askLyrics({ q: input.value })).filter((x) => x.syncedLyrics || x.plainLyrics).slice(0, 12);
      if (lyr.key !== wanted) return;
      results.replaceChildren(...(list.length ? list.map((x) => el('button', { className: 'result', onclick: () => useLyrics(x) },
        el('strong', { textContent: x.trackName }), el('span', { textContent: `${x.artistName} · ${time(x.duration)} · ${x.syncedLyrics ? 'sincronizada' : 'sin tiempos'}` }))) : [el('p', { textContent: 'Sin resultados. Prueba solo con el título.' })]));
    } catch { results.replaceChildren(el('p', { textContent: 'No se pudo conectar con el servicio de letras.' })); }
  } }, input, action('Buscar'));
  const paste = el('textarea', { rows: 5, placeholder: 'O pega aquí la letra (también vale el formato .lrc)' });
  $('#lyrics').append(form, results, paste,
    action('Usar texto pegado', () => {
      const text = paste.value.trim();
      if (text) useLyrics(parseLrc(text).length ? { syncedLyrics: text } : { plainLyrics: text });
    }),
    action('Volver a la automática', () => { delete state.myLyrics[wanted]; save(); lyr.cache.delete(wanted); lyr.key = ''; }));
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
    lyr.editing = false;
    captions(false);
    if (state.myLyrics[wanted]) return showLyrics(state.myLyrics[wanted]);
    message('Buscando la letra…');
    try {
      if (!lyr.cache.has(wanted)) lyr.cache.set(wanted, await findLyrics(t, duration()));
      if (lyr.key === wanted && !lyr.editing) showLyrics(lyr.cache.get(wanted));
    } catch {
      if (lyr.key !== wanted || lyr.editing) return;
      captions(true);
      message('No se pudo conectar con el servicio de letras.');
      $('#lyrics').append(action('Reintentar', () => (lyr.key = '')));
    }
    return;
  }
  if (lyr.plain && Date.now() - lyr.userScroll > 4000) {
    const box = $('#lyrics');
    // Deja un margen para la introducción y el final.
    const progress = Math.min(Math.max((position() / duration() - 0.08) / 0.84, 0), 1);
    const lines = box.querySelectorAll('.line');
    if (lines.length) box.scrollTo({ top: Math.max(lines[Math.floor(progress * (lines.length - 1))].offsetTop - box.clientHeight * 0.3, 0), behavior: 'smooth' });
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
$('#editLyrics').onclick = openEditor;
$('#captions').onclick = () => captions(!lyr.captions);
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
