/* Letras de varias fuentes: archivo local, LRCLIB, Genius, descripción del vídeo y lyrics.ovh. Siempre animadas. */
const lyr = { on: true, key: '', lines: [], active: -1, cache: new Map(), userScroll: 0 };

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

// Muchos vídeos oficiales incluyen la letra en la descripción, tras un título "Letra".
function fromDescription(text) {
  const lines = text.split('\n').map((x) => x.trim());
  const start = lines.findIndex((x) => /^[^\p{L}]*(letra|lyrics)(\s*\/\s*(letra|lyrics))?([^\p{L}].{0,40})?$/iu.test(x) && !/https?:|\b(by|por):/i.test(x));
  if (start < 0) return null;
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (/https?:|www\.|©|℗|^#|^@|^(s[ií]gue|follow|suscr|subscribe|cr[eé]ditos|credits|prod|instagram|tiktok)\b/i.test(line) || /^[-_=*]{3,}/.test(line)) break;
    if (line || out.at(-1)) out.push(line);
  }
  return out.filter(Boolean).length >= 8 ? out.join('\n').trim() : null;
}
async function videoDescription(id) {
  if (!state.ytKey) return null;
  try {
    const data = await json(`https://www.googleapis.com/youtube/v3/videos?${new URLSearchParams({ part: 'snippet', id, key: state.ytKey })}`);
    return fromDescription(data.items?.[0]?.snippet?.description || '');
  } catch { return null; }
}
// Genius: busca la canción y lee el texto de su página.
function parseGenius(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const boxes = [...doc.querySelectorAll('[data-lyrics-container="true"]')];
  if (!boxes.length) return null;
  const text = boxes.map((b) => {
    b.querySelectorAll('[data-exclude-from-selection="true"], script, style').forEach((n) => n.remove());
    b.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
    return b.textContent;
  }).join('\n').replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return text.length > 40 ? text : null;
}
async function fromGenius(info) {
  const hits = await window.pikafy.geniusSearch(`${info.artist} ${info.title}`);
  const title = norm(info.title), artist = norm(info.artist);
  const same = (a, b) => !!a && !!b && (a === b || ` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `));
  const pick = hits.find((h) => same(norm(clean(h.title)), title) && (!artist || same(norm(h.artist), artist)));
  if (!pick) return null;
  const html = await window.pikafy.geniusPage(pick.url);
  return html ? parseGenius(html) : null;
}
// Letra sin tiempos: se reparte la duración de la canción según la longitud de cada línea.
function estimate(text, dur) {
  if (!dur) return [];
  const rows = [];
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const l = raw.trim();
    if (/^\[[^\]]*\]$/.test(l)) continue; // [Verso 1], [Estribillo]…
    if (!l) { if (rows.length && rows.at(-1).text) rows.push({ text: '', w: 7 }); continue; }
    rows.push({ text: l, w: Math.max(l.length, 6) });
  }
  while (rows.length && !rows.at(-1).text) rows.pop();
  const start = Math.min(dur * 0.06, 18), end = dur * 0.95;
  const total = rows.reduce((n, r) => n + r.w, 0) || 1;
  const out = [];
  let t = start;
  for (const r of rows) {
    if (r.text) out.push({ time: t, text: r.text });
    t += ((end - start) * r.w) / total;
  }
  return out;
}
const asLyrics = (text, source) => (parseLrc(text).length ? { syncedLyrics: text, source } : { plainLyrics: text, source });

// Prueba las fuentes por orden: la letra con tiempos de LRCLIB si existe; si no, Genius con tiempos automáticos.
async function findAll(t, duration) {
  if (t.source === 'local') {
    const text = await window.pikafy.sidecar(t.id);
    if (text?.trim()) return asLyrics(text, 'tu archivo');
  }
  let found = null, error = null;
  try { found = await findLyrics(t, duration); } catch (e) { error = e; }
  if (found) found = { ...found, source: 'LRCLIB' };
  if (found?.syncedLyrics || found?.instrumental) return found;
  const info = songInfo(t);
  if (info.artist && info.title) {
    try {
      const text = await fromGenius(info);
      if (text) return { plainLyrics: text, source: 'Genius' };
    } catch { /* se prueba con la siguiente fuente */ }
  }
  if (found?.plainLyrics) return found;
  if (t.source === 'youtube') {
    const text = await videoDescription(t.id);
    if (text) return { plainLyrics: text, source: 'la descripción del vídeo' };
  }
  if (info.artist && info.title) {
    const text = (await window.pikafy.lyricsOvh(info.artist, info.title))?.replace(/^Paroles de la chanson.*\n/i, '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
    if (text) return { plainLyrics: text, source: 'lyrics.ovh' };
  }
  if (error) throw error;
  return found;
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
  $('#source').textContent = '';
  lyr.lines = [];
  $('#lyrics').replaceChildren(el('p', { textContent: text }));
}
function showLyrics(found) {
  const synced = found?.syncedLyrics ? parseLrc(found.syncedLyrics) : [];
  let lines = synced, auto = false;
  if (!synced.length && found?.plainLyrics) { lines = estimate(found.plainLyrics, duration()); auto = lines.length > 0; }
  $('#lyrics').scrollTop = 0;
  if (!lines.length) return message(found?.instrumental ? 'Esta canción es instrumental.' : 'No he encontrado la letra de esta canción.');
  $('#source').textContent = `Fuente: ${found.source}${auto ? ' · tiempos automáticos' : ''}`;
  // Puntos animados durante la introducción.
  lyr.lines = lines[0].time > 4 ? [{ time: 0, text: '• • •' }, ...lines] : lines;
  lyr.active = -1;
  $('#lyrics').replaceChildren(...lyr.lines.map((l) => {
    const dots = l.text === '• • •';
    const words = dots ? ['•', '•', '•'] : l.text.split(' ');
    return el('button', { className: `line${dots ? ' dots' : ''}`, onclick: () => {
      if (current().source === 'youtube') yt.seekTo(Math.max(l.time, 0), true); else audio.currentTime = Math.max(l.time, 0);
      lyr.userScroll = 0;
    } }, ...words.flatMap((w) => [el('span', { className: 'word', textContent: w }), ' ']));
  }));
}
// Reparte la duración de la línea entre sus palabras según su longitud (aproximado).
function sing(now) {
  const line = lyr.lines[lyr.active];
  const node = $('#lyrics').children[lyr.active];
  if (!line || !node) return;
  const words = node.querySelectorAll('.word');
  const gap = (lyr.lines[lyr.active + 1]?.time ?? line.time + 5) - line.time;
  const letters = [...words].reduce((n, w) => n + w.textContent.length + 1, 0);
  const span = line.text === '• • •' ? gap : Math.min(gap * 0.9, letters * 0.11 + 0.6);
  let before = 0;
  for (const w of words) {
    w.classList.toggle('sung', now - line.time >= (before / letters) * span);
    before += w.textContent.length + 1;
  }
}
const setAnimation = () => $('#lyrics').classList.add('animate'); // siempre animadas

async function tickLyrics() {
  const t = current();
  if (!t || !lyr.on || t.source === 'radio') return;
  if (lyr.key !== key(t)) {
    // Se espera a conocer la duración y el título real.
    if (!duration() || t.title === 'Vídeo del enlace') return;
    const wanted = (lyr.key = key(t));
    message('Buscando la letra…');
    try {
      if (!lyr.cache.has(wanted)) lyr.cache.set(wanted, await findAll(t, duration()));
      if (lyr.key === wanted) showLyrics(lyr.cache.get(wanted));
    } catch {
      if (lyr.key !== wanted) return;
      message('No se pudo conectar con el servicio de letras.');
      $('#lyrics').append(el('button', { className: 'chip', textContent: 'Reintentar', onclick: () => (lyr.key = '') }));
    }
    return;
  }
  if (!lyr.lines.length) return;
  const now = position();
  let i = lyr.lines.findIndex((l) => l.time > now + 0.15);
  i = (i === -1 ? lyr.lines.length : i) - 1;
  if (i === lyr.active) {
    $('#lyrics').classList.toggle('browsing', Date.now() - lyr.userScroll < 4000);
    sing(now);
    return;
  }
  lyr.active = i;
  const box = $('#lyrics');
  [...box.children].forEach((n, k) => {
    n.classList.toggle('active', k === i);
    n.classList.toggle('past', k < i);
    n.dataset.far = Math.min(Math.abs(k - Math.max(i, 0)), 4);
  });
  sing(now);
  // Si estás desplazándote a mano, no se mueve durante unos segundos.
  if (Date.now() - lyr.userScroll < 4000) return;
  const line = box.children[Math.max(i, 0)];
  box.scrollTo({ top: line.offsetTop - box.clientHeight * 0.3, behavior: 'smooth' });
}
for (const type of ['wheel', 'pointerdown']) $('#lyrics').addEventListener(type, (e) => { if (!e.target.closest('button')) lyr.userScroll = Date.now(); });
$('#lyricsButton').onclick = () => {
  lyr.on = !lyr.on;
  // Reintenta las que no se encontraron.
  if (!lyr.on) { lyr.cache.delete(lyr.key); lyr.key = ''; }
  updateSide();
};
updateSide();
setAnimation();
setInterval(tickLyrics, 100);
