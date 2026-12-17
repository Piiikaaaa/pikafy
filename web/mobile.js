// Gestos y barra de abajo para el móvil (solo en la versión web).
(() => {
  const $ = (s) => document.querySelector(s);
  const mq = window.matchMedia('(max-width: 820px)');
  // Barra de abajo: Inicio, Buscar, Biblioteca
  const nav = document.createElement('nav');
  nav.id = 'mnav';
  const mk = (id, name, label) => { const b = document.createElement('button'); b.dataset.n = id; b.append(icon(name), document.createTextNode(label)); nav.append(b); return b; }; // icon() es de app.js
  const home = mk('home', 'home', 'Inicio'), find = mk('find', 'search', 'Buscar'), lib = mk('lib', 'library', 'Biblioteca');
  document.body.append(nav);
  const mark = (n) => nav.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.n === n));
  const show = (on) => document.body.classList.toggle('m-lib', on);
  home.onclick = () => { show(false); mark('home'); $('#homeBtn').click(); };
  find.onclick = () => { show(false); mark('find'); $('#find input').focus(); };
  lib.onclick = () => { const on = !document.body.classList.contains('m-lib'); show(on); mark(on ? 'lib' : 'home'); };
  // Al elegir algo de la biblioteca se vuelve al contenido.
  $('#library').addEventListener('click', (e) => { if (e.target.closest('.libitem')) setTimeout(() => { show(false); mark('home'); }, 0); });
  $('#find').addEventListener('submit', () => { show(false); $('#find input').blur(); });
  mark('home');
  // Altura del reproductor (para que el panel de la derecha no lo tape).
  const player = $('#player');
  const measure = () => document.documentElement.style.setProperty('--mplayer', player.offsetHeight + 'px');
  if (window.ResizeObserver) new ResizeObserver(measure).observe(player);
  measure();
  mq.addEventListener && mq.addEventListener('change', () => show(false));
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
