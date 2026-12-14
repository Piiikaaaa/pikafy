const { app, BrowserWindow, ipcMain, dialog, globalShortcut, shell, net, nativeImage } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const updater = require('./updater.js');

app.setName('Pikafy');
app.setAppUserModelId('local.pikafy'); // identifica la app en la barra de tareas

// Las teclas multimedia las gestiona la app, así sirven para todas las fuentes.
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling');

const AUDIO = { '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav', '.aac': 'audio/aac' };
const UI = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/lyrics.js': ['lyrics.js', 'text/javascript; charset=utf-8'], '/cloud.js': ['cloud.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] };
const localFiles = new Map(); // id -> ruta
let win, port;

const dataPath = () => path.join(app.getPath('userData'), 'pikafy.json');
function loadData() {
  try { return JSON.parse(fs.readFileSync(dataPath(), 'utf8')); } catch { return {}; }
}
function saveData(patch) {
  const data = { ...loadData(), ...patch };
  fs.writeFileSync(dataPath() + '.tmp', JSON.stringify(data));
  fs.renameSync(dataPath() + '.tmp', dataPath());
}

async function scan(dir, out = []) {
  let entries = [];
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await scan(full, out);
    else if (AUDIO[path.extname(e.name).toLowerCase()]) {
      const id = crypto.createHash('sha1').update(full).digest('hex').slice(0, 20);
      localFiles.set(id, full);
      const name = path.basename(e.name, path.extname(e.name));
      const parts = name.split(' - ');
      const added = await fs.promises.stat(full).then((s) => s.mtimeMs, () => 0);
      out.push({ added, album: path.basename(dir), source: 'local', id, title: parts.length > 1 ? parts.slice(1).join(' - ') : name, artist: parts.length > 1 ? parts[0] : path.basename(dir) });
    }
  }
  return out;
}
async function library() {
  localFiles.clear();
  const { folder } = loadData();
  return folder ? scan(folder) : [];
}

// Letra guardada junto a la canción: "Canción.lrc" o "Canción.txt".
async function sidecar(id) {
  const file = localFiles.get(id);
  if (!file) return null;
  for (const ext of ['.lrc', '.txt']) {
    const other = file.slice(0, -path.extname(file).length) + ext;
    try {
      if ((await fs.promises.stat(other)).size < 200000) return await fs.promises.readFile(other, 'utf8');
    } catch {}
  }
  return null;
}

// Segunda fuente de letras (sin tiempos).
async function lyricsOvh(artist, title) {
  try {
    const r = await net.fetch(`https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`, { signal: AbortSignal.timeout(8000) });
    const { lyrics } = await r.json();
    return typeof lyrics === 'string' ? lyrics : null;
  } catch { return null; }
}

// Letras de Genius: su API no incluye el texto, así que se lee la página de la canción (solo genius.com).
const GENIUS_URL = /^https:\/\/genius\.com\/[\w%.\-]+$/;
async function geniusSearch(q) {
  try {
    const r = await net.fetch(`https://genius.com/api/search/multi?per_page=5&q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json' } });
    if (!r.ok) return [];
    const data = await r.json();
    const hits = [];
    for (const section of data.response?.sections || []) {
      for (const h of section.hits || []) {
        const x = h.result;
        if (h.type === 'song' && x?.url) hits.push({ title: String(x.title || ''), artist: String(x.primary_artist?.name || x.artist_names || ''), url: String(x.url) });
      }
    }
    return hits.filter((h) => GENIUS_URL.test(h.url)).slice(0, 8);
  } catch { return []; }
}
async function geniusPage(url) {
  if (!GENIUS_URL.test(String(url))) return null;
  try {
    const r = await net.fetch(url, { signal: AbortSignal.timeout(10000) });
    return r.ok ? (await r.text()).slice(0, 3000000) : null;
  } catch { return null; }
}

// Portada como "data:" para poder leer sus colores (muchas webs de imágenes no dejan leerlas desde la app).
async function artData(url) {
  try {
    const u = new URL(String(url));
    if (u.protocol !== 'https:' || u.username || u.password || u.port || /^(localhost|\[|\d+\.\d+\.\d+\.\d+$)/i.test(u.hostname) || !u.hostname.includes('.')) return null;
    const r = await net.fetch(u.href, { signal: AbortSignal.timeout(6000) });
    const type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!r.ok || !/^image\/(jpeg|png|webp|gif|avif)$/.test(type)) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    return buf.length && buf.length <= 2500000 ? `data:${type};base64,${buf.toString('base64')}` : null;
  } catch { return null; }
}

// Letras con tiempos de NetEase (servicio no oficial): se usan para dar tiempos exactos al texto de Genius.
const NETEASE = { Referer: 'https://music.163.com/', Accept: 'application/json' };
async function neteaseSearch(q) {
  try {
    const r = await net.fetch(`https://music.163.com/api/search/get/web?csrf_token=&hlpretag=&hlposttag=&type=1&offset=0&total=true&limit=8&s=${encodeURIComponent(q)}`, { headers: NETEASE, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return [];
    const songs = JSON.parse(await r.text()).result?.songs || [];
    return songs.slice(0, 8).map((s) => ({
      id: Number(s.id), title: String(s.name || ''),
      artist: (s.artists || s.ar || []).map((a) => String(a.name || '')).join(', '),
      duration: Number(s.duration || s.dt || 0) / 1000,
    })).filter((s) => Number.isSafeInteger(s.id) && s.id > 0);
  } catch { return []; }
}
async function neteaseLyric(id) {
  id = Number(id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  try {
    const r = await net.fetch(`https://music.163.com/api/song/lyric?id=${id}&lv=1&kv=1&tv=-1`, { headers: NETEASE, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const text = JSON.parse(await r.text()).lrc?.lyric;
    return typeof text === 'string' ? text.slice(0, 200000) : null;
  } catch { return null; }
}

function serve(req, res) {
  // Solo se atiende a la propia app.
  if (req.headers.host !== `localhost:${port}`) return res.writeHead(403).end();
  const url = req.url.split('?')[0];
  if (UI[url]) {
    res.writeHead(200, { 'Content-Type': UI[url][1] });
    return fs.createReadStream(path.join(__dirname, 'ui', UI[url][0])).pipe(res);
  }
  const file = url.startsWith('/local/') && localFiles.get(url.slice(7));
  if (!file) return res.writeHead(404).end();
  fs.stat(file, (err, st) => {
    if (err) return res.writeHead(404).end();
    let start = 0, end = st.size - 1, status = 200;
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m && (m[1] || m[2])) {
      if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(Number(m[2]), end); }
      else start = Math.max(st.size - Number(m[2]), 0);
      status = 206;
    }
    if (start > end) return res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }).end();
    const headers = { 'Content-Type': AUDIO[path.extname(file).toLowerCase()], 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 };
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
    res.writeHead(status, headers);
    fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  });
}

function createWindow() {
  let icon;
  try { icon = nativeImage.createFromBuffer(Buffer.from(require('./ui/icon.js'), 'base64')); } catch {}
  win = new BrowserWindow({
    ...(icon && !icon.isEmpty() ? { icon } : {}),
    width: 1400, height: 840, minWidth: 1100, minHeight: 600,
    backgroundColor: '#000000', autoHideMenuBar: true, title: 'Pikafy',
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#000000', symbolColor: '#ffffff', height: 64 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), autoplayPolicy: 'no-user-gesture-required' },
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(`http://localhost:${port}/`)) e.preventDefault(); });
  // El vídeo de YouTube no puede seguir sonando sin verse.
  win.on('minimize', () => win.webContents.send('control', 'hidden'));
  win.loadURL(`http://localhost:${port}/`);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    ipcMain.handle('load', () => ({ profile: os.userInfo().username, ...loadData() }));
    ipcMain.handle('save', (_e, d) => saveData({ favorites: d.favorites, playlists: d.playlists, ytKey: d.ytKey, volume: d.volume, recent: d.recent, profile: d.profile, offsets: d.offsets, myLyrics: d.myLyrics, animate: d.animate, avatar: d.avatar, following: d.following, plays: d.plays, cloud: d.cloud, sync: d.sync, seen: d.seen, share: d.share, last: d.last, liveYt: d.liveYt, saver: d.saver }));
    ipcMain.handle('library', library);
    ipcMain.handle('sidecar', (_e, id) => sidecar(String(id)));
    ipcMain.handle('lyricsOvh', (_e, artist, title) => lyricsOvh(String(artist), String(title)));
    ipcMain.handle('neteaseSearch', (_e, q) => neteaseSearch(String(q)));
    ipcMain.handle('neteaseLyric', (_e, id) => neteaseLyric(id));
    ipcMain.handle('artData', (_e, url) => artData(url));
    ipcMain.handle('geniusSearch', (_e, q) => geniusSearch(String(q)));
    ipcMain.handle('geniusPage', (_e, url) => geniusPage(String(url)));
    ipcMain.handle('version', () => updater.current());
    ipcMain.handle('update', () => updater.install(win));
    ipcMain.handle('versionInfo', () => updater.info());
    ipcMain.handle('checkUpdate', (_e, manual) => updater.check(!!manual));
    ipcMain.handle('installUpdate', () => updater.installPending());
    // La pantalla ha cargado bien: la actualización se da por buena.
    ipcMain.handle('ready', () => fs.rmSync(path.join(app.getPath('userData'), 'update-tries'), { force: true }));
    ipcMain.handle('pickFolder', async () => {
      const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
      if (!r.canceled) saveData({ folder: r.filePaths[0] });
      return library();
    });
    const server = http.createServer(serve);
    server.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      createWindow();
      for (const [key, action] of [['MediaPlayPause', 'toggle'], ['MediaNextTrack', 'next'], ['MediaPreviousTrack', 'prev']])
        globalShortcut.register(key, () => win.webContents.send('control', action));
    });
  });
  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('window-all-closed', () => app.quit());
}
