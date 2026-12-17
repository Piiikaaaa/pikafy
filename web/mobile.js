// Gestos y barra de abajo para el móvil (solo en la versión web).
(() => {
  const $ = (s) => document.querySelector(s);
  const mq = window.matchMedia('(max-width: 820px)');
  // Barra de abajo: Inicio, Buscar, Biblioteca
  const nav = document.createElement('nav');
  nav.id = 'mnav';
  const mk = (id, name, label) => { const b = document.createElement('button'); b.dataset.n = id; b.append(icon(name), document.createTextNode(label)); nav.append(b); return b; }; // icon() es de app.js
  const home = mk('home', 'home', 'Inicio'), find = mk('find', 'search', 'Buscar'), lib = mk('lib', 'library', 'Tu biblioteca'), add = mk('add', 'plus', 'Crear');
  document.body.append(nav);
  const body = document.body;
  const mark = (n) => nav.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.n === n));
  const set = (cls, on) => body.classList.toggle(cls, on);
  const leave = () => { set('m-np', false); set('m-lib', false); }; // cualquier botón de abajo cierra "Reproduciendo"
  home.onclick = () => { leave(); set('m-search', false); mark('home'); $('#homeBtn').click(); };
  find.onclick = () => { leave(); set('m-search', true); mark('find'); $('#find input').focus(); };
  lib.onclick = () => { const on = !body.classList.contains('m-lib'); leave(); set('m-lib', on); set('m-search', false); mark(on ? 'lib' : 'home'); };
  add.onclick = () => { leave(); $('#create').click(); };
  // Al elegir algo de la biblioteca se vuelve al contenido.
  $('#library').addEventListener('click', (e) => { if (e.target.closest('.libitem')) setTimeout(() => { set('m-lib', false); mark('home'); }, 0); });
  $('#find').addEventListener('submit', () => { set('m-lib', false); $('#find input').blur(); });
  mark('home');
  // Filtros de arriba: copian a los del Inicio (Todo / Música / Radio) y los pulsan.
  const chips = document.createElement('div');
  chips.id = 'mchips';
  $('#top').append(chips);
  const syncChips = () => {
    const src = [...document.querySelectorAll('#content .homechips .chip')];
    const sig = src.map((b) => b.textContent + (b.classList.contains('on') ? '*' : '')).join('|');
    if (chips.dataset.sig === sig) return;
    chips.dataset.sig = sig;
    chips.replaceChildren(...src.map((b) => { const c = document.createElement('button'); c.textContent = b.textContent; c.classList.toggle('on', b.classList.contains('on')); c.onclick = () => b.click(); return c; }));
  };
  new MutationObserver(syncChips).observe($('#content'), { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  syncChips();
  // "Reproduciendo": se abre tocando la canción de abajo o los botones de letra/cola, y se cierra con la flecha.
  const close = document.createElement('button');
  close.id = 'mclose'; close.title = 'Cerrar'; close.append(icon('back'));
  close.onclick = () => set('m-np', false);
  body.append(close);
  $('#now').addEventListener('click', (e) => { if (!e.target.closest('button') && !$('#side').hidden) { set('m-lib', false); set('m-np', !body.classList.contains('m-np')); } });
  for (const id of ['#lyricsButton', '#queueBtn']) $(id).addEventListener('click', () => set('m-np', true));

  // Radio con la pantalla bloqueada: controles en la pantalla de bloqueo (Media Session). El vídeo de YouTube NO sigue sonando en segundo plano.
  if ('mediaSession' in navigator) {
    const ms = navigator.mediaSession;
    const click = (sel) => () => $(sel).click();
    for (const [a, sel] of [['play', '#play'], ['pause', '#play'], ['nexttrack', '#next'], ['previoustrack', '#prev']]) { try { ms.setActionHandler(a, click(sel)); } catch {} }
    let last = '';
    setInterval(() => {
      let t = null; try { t = current(); } catch {}
      if (!t || t.source !== 'radio') { if (last) { ms.metadata = null; ms.playbackState = 'none'; last = ''; } return; }
      const sig = `${t.id}|${t.title}`;
      if (sig !== last) {
        last = sig;
        const art = typeof thumb === 'function' && t.art ? [{ src: thumb(t.art) }] : [];
        ms.metadata = new MediaMetadata({ title: t.title || 'Radio', artist: t.artist || 'Radio en directo', album: 'Pikafy', artwork: art });
      }
      ms.playbackState = audio.paused ? 'paused' : 'playing';
    }, 1000);
  }
  // YouTube con la pantalla apagada: se abre en la app oficial de YouTube (con Premium suena en segundo plano).
  const yt = document.createElement('button');
  yt.id = 'mopen'; yt.textContent = 'Abrir en YouTube'; yt.hidden = true;
  yt.onclick = () => { const t = current(); if (t && t.source === 'youtube' && /^[\w-]{11}$/.test(t.id)) window.open('https://www.youtube.com/watch?v=' + t.id, '_blank', 'noopener'); };
  body.append(yt);
  setInterval(() => { let t = null; try { t = current(); } catch {} yt.hidden = !(t && t.source === 'youtube' && /^[\w-]{11}$/.test(t.id) && body.classList.contains('m-np')); }, 400);
  // Color del reproductor según la portada, como en Spotify.
  const player = $('#player');
  const tint = () => { try { const t = current(); if (t && t.art) tintFrom(t.art, player); else player.style.removeProperty('--tint'); } catch {} };
  new MutationObserver(tint).observe($('#art'), { childList: true });
  tint();
  mq.addEventListener && mq.addEventListener('change', () => leave());
  // Altura del reproductor (para que el vídeo y el panel no lo tapen).
  const measure = () => document.documentElement.style.setProperty('--mplayer', player.offsetHeight + 'px');
  if (window.ResizeObserver) new ResizeObserver(measure).observe(player);
  measure();
  // Un toque en una canción la reproduce (en el ordenador es doble clic).
  document.addEventListener('click', (e) => {
    if (!mq.matches) return;
    const row = e.target.closest('.row');
    if (!row || e.target.closest('button, a, input, select')) return;
    row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  });
  // Mantener pulsado = clic derecho (menú de la canción o la lista).
  let timer = 0, sx = 0, sy = 0, fired = false;
  const clear = () => clearTimeout(timer);
  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return clear();
    const t = e.touches[0]; sx = t.clientX; sy = t.clientY; fired = false;
    const target = e.target;
    timer = setTimeout(() => {
      fired = true;
      if (navigator.vibrate) navigator.vibrate(10);
      target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: sx, clientY: sy, button: 2 }));
    }, 550);
  }, { passive: true });
  document.addEventListener('touchmove', (e) => { const t = e.touches[0]; if (Math.abs(t.clientX - sx) > 8 || Math.abs(t.clientY - sy) > 8) clear(); }, { passive: true });
  document.addEventListener('touchend', (e) => { clear(); if (fired) e.preventDefault(); }, { passive: false });
  document.addEventListener('touchcancel', clear, { passive: true });
})();
