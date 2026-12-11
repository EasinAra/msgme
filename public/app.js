/* msgme frontend — tiny SPA, hash routing, live updates over SSE */

const app = document.getElementById('app');
const SAVED_KEY = 'msgme.saved';
const NAME_KEY = 'msgme.name';

let CFG = { ownerName: '…', tagline: '', avatar: '💬', title: 'Message' };
let ES = null;
let currentThreadId = null;

/* ---------------------------------------------------------------- utils -- */
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const pad = (n) => String(n).padStart(2, '0');
function timeShort(ts) {
  const d = new Date(ts);
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}
function dayLabel(ts) {
  const d = new Date(ts);
  const t = new Date();
  const one = 24 * 3600 * 1000;
  const midnight = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  if (d.getTime() >= midnight) return 'Today';
  if (d.getTime() >= midnight - one) return 'Yesterday';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === t.getFullYear() ? undefined : 'numeric' });
}
function listTime(ts) {
  const d = new Date(ts);
  const t = new Date();
  const one = 24 * 3600 * 1000;
  const midnight = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  if (d.getTime() >= midnight) return timeShort(ts);
  if (d.getTime() >= midnight - one) return 'Yesterday';
  if (d.getTime() >= midnight - 6 * one) return d.toLocaleDateString(undefined, { weekday: 'short' });
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  let data = null;
  try {
    data = await res.json();
  } catch {}
  return { ok: res.ok, status: res.status, data };
}

function toast(msg) {
  let t = document.querySelector('.toast');
  if (!t) {
    t = document.createElement('div');
    t.className = 'toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  requestAnimationFrame(() => t.classList.add('show'));
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 2600);
}

function savedThreads() {
  try {
    const v = JSON.parse(localStorage.getItem(SAVED_KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => x && typeof x.id === 'string') : [];
  } catch {
    return [];
  }
}
function rememberThread(entry) {
  const list = savedThreads().filter((x) => x.id !== entry.id);
  list.unshift(entry);
  localStorage.setItem(SAVED_KEY, JSON.stringify(list.slice(0, 20)));
}

function autoGrow(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 130) + 'px';
}

/* ------------------------------------------------------------- SSE glue -- */
function openStream(url, handlers) {
  closeStream();
  if (!('EventSource' in window)) return;
  ES = new EventSource(url);
  for (const [name, fn] of Object.entries(handlers)) ES.addEventListener(name, fn);
}

function closeStream() {
  if (ES) {
    ES.close();
    ES = null;
  }
}

/* ---------------------------------------------------------------- router -- */
function render() {
  closeStream();
  setUnreadTitle(0);
  const hash = location.hash.slice(1) || '/';

  let m;
  if ((m = hash.match(/^\/t\/([a-f0-9]{32})$/))) return renderThread(m[1]);
  if ((m = hash.match(/^\/admin\/([a-f0-9]{32})$/))) return renderAdmin(m[1]);
  if (hash === '/admin') return renderAdmin(null);
  return renderHome();
}

window.addEventListener('hashchange', render);

/* ------------------------------------------------------------------ home -- */
function renderHome() {
  document.title = CFG.title;
  const saved = savedThreads();

  app.innerHTML = `
    <div class="home fade-in">
      <div class="hero">
        <div class="avatar">${esc(CFG.avatar)}</div>
        <h1>${esc(CFG.ownerName)}</h1>
        <p>${esc(CFG.tagline)}</p>
      </div>

      ${
        saved.length
          ? `<div class="saved">
              <h3>Your conversations</h3>
              ${saved
                .map(
                  (t) => `
                <a class="saved-item" href="#/t/${t.id}">
                  <div class="initial">${esc((t.name || 'A').slice(0, 1))}</div>
                  <div class="who">
                    <b>${esc(t.name || 'Anonymous')}</b>
                    <div class="snippet">${esc(t.preview || 'Open conversation')}</div>
                  </div>
                  <span class="chev">›</span>
                </a>`
                )
                .join('')}
            </div>`
          : ''
      }

      <form class="card compose" id="compose">
        <input class="field" id="gname" maxlength="60" placeholder="Your name (optional)" autocomplete="name" value="${esc(localStorage.getItem(NAME_KEY) || '')}" />
        <textarea class="field" id="gbody" maxlength="4000" placeholder="Write a message…" rows="3"></textarea>
        <input type="text" id="hp" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px;opacity:0;height:0;width:0" />
        <div class="error" id="gerr"></div>
        <button class="btn" type="submit" id="gsend">Send message</button>
      </form>

      <div class="foot">
        Replies show up right here${saved.length ? '' : ' — keep this page saved.'}<br />
        <a href="#/admin">Owner sign in</a>
      </div>
    </div>`;

  const body = document.getElementById('gbody');
  body.addEventListener('input', () => autoGrow(body));

  document.getElementById('compose').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('gsend');
    const err = document.getElementById('gerr');
    const name = document.getElementById('gname').value.trim();
    const text = body.value.trim();
    err.textContent = '';
    if (!text) {
      err.textContent = 'Write a message first.';
      body.focus();
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Sending…';
    const res = await api('/api/threads', {
      method: 'POST',
      body: JSON.stringify({ name, body: text, hp: document.getElementById('hp').value }),
    });
    if (!res.ok || !res.data?.id) {
      btn.disabled = false;
      btn.textContent = 'Send message';
      err.textContent = res.data?.error || 'Could not send. Check your connection.';
      return;
    }
    localStorage.setItem(NAME_KEY, name);
    rememberThread({ id: res.data.id, name: name || 'Anonymous', at: Date.now(), preview: text.slice(0, 90) });
    location.hash = '#/t/' + res.data.id;
  });

  if (!saved.length && window.matchMedia('(hover: hover)').matches) setTimeout(() => body.focus({ preventScroll: true }), 250);
}

/* ---------------------------------------------------------------- thread -- */
function bubblesHtml(messages, meSide) {
  let lastDay = '';
  let html = '';
  for (const m of messages) {
    const day = dayLabel(m.at);
    if (day !== lastDay) {
      html += `<div class="day">${esc(day)}</div>`;
      lastDay = day;
    }
    const me = m.sender === meSide;
    html += `<div class="bubble ${me ? 'me' : 'them'}">${esc(m.body)}<span class="time">${timeShort(m.at)}</span></div>`;
  }
  return html;
}

function scrollBottom(el, smooth = false) {
  el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
}

async function renderThread(id) {
  currentThreadId = id;
  const res = await api('/api/threads/' + id);

  if (!res.ok) {
    document.title = CFG.title;
    localStorage.setItem(SAVED_KEY, JSON.stringify(savedThreads().filter((t) => t.id !== id)));
    app.innerHTML = `
      <div class="empty fade-in">
        <span class="big">🕳️</span>
        This conversation is gone or the link is wrong.<br /><br />
        <a class="btn ghost small-btn" href="#/">Start a new one</a>
      </div>`;
    return;
  }

  const thread = res.data;
  document.title = `${thread.name} · ${CFG.title}`;
  rememberThread({ id, name: thread.name, at: thread.last_at, preview: thread.messages.at(-1)?.body.slice(0, 90) || '' });

  app.innerHTML = `
    <div class="thread fade-in">
      <div class="thread-head">
        <a class="icon-btn" href="#/" aria-label="Back">‹</a>
        <div class="initial">${esc((thread.name || 'A').slice(0, 1))}</div>
        <div class="title">
          <b>${esc(thread.name)}</b>
          <span><span class="live"><i></i>live</span> · with ${esc(CFG.ownerName)}</span>
        </div>
      </div>
      <div class="messages" id="messages">${bubblesHtml(thread.messages, 'guest')}</div>
      <form class="composer" id="composer">
        <textarea id="input" rows="1" maxlength="4000" placeholder="Write a message…"></textarea>
        <button class="send" type="submit" aria-label="Send">
          <svg viewBox="0 0 24 24"><path d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z"/></svg>
        </button>
      </form>
    </div>`;

  const box = document.getElementById('messages');
  const input = document.getElementById('input');
  const form = document.getElementById('composer');

  scrollBottom(box);
  input.addEventListener('input', () => autoGrow(input));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    const btn = form.querySelector('.send');
    btn.disabled = true;
    const r = await api(`/api/threads/${id}/messages`, { method: 'POST', body: JSON.stringify({ body: text }) });
    btn.disabled = false;
    if (!r.ok) {
      toast(r.data?.error || 'Message did not send');
      return;
    }
    input.value = '';
    autoGrow(input);
    await refreshMessages();
    scrollBottom(box, true);
  });

  async function refreshMessages() {
    const r = await api('/api/threads/' + id);
    if (!r.ok) return;
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
    box.innerHTML = bubblesHtml(r.data.messages, 'guest');
    document.title = `${r.data.name} · ${CFG.title}`;
    if (nearBottom) scrollBottom(box, true);
  }

  openStream('/api/stream?thread=' + id, {
    message: refreshMessages,
  });
}

/* ----------------------------------------------------------------- admin -- */
function setUnreadTitle(n) {
  if (/^#\/admin/.test(location.hash)) document.title = n > 0 ? `(${n}) Inbox` : 'Inbox';
}

async function renderAdmin(openId) {
  const res = await api('/api/admin/threads');

  if (res.status === 401) {
    document.title = 'Sign in';
    app.innerHTML = `
      <div class="fade-in">
        <div class="admin-head"><h1>Owner sign in</h1><a class="icon-btn" href="#/" aria-label="Back">‹</a></div>
        <form class="card login" id="login">
          <h2>Your inbox</h2>
          <p>Enter the passcode to read and reply to messages.</p>
          <input class="field" id="pass" type="password" placeholder="Passcode" autocomplete="current-password" />
          <div class="error" id="lerr"></div>
          <button class="btn" type="submit">Sign in</button>
        </form>
        <div class="foot">Guests don't see this page.</div>
      </div>`;

    const form = document.getElementById('login');
    document.getElementById('pass').focus();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const pass = document.getElementById('pass').value;
      const err = document.getElementById('lerr');
      const btn = form.querySelector('.btn');
      btn.disabled = true;
      const r = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ pass }) });
      btn.disabled = false;
      if (!r.ok) {
        err.textContent = r.data?.error || 'Wrong passcode.';
        return;
      }
      renderAdmin(null);
    });
    return;
  }

  if (!res.ok) {
    app.innerHTML = `<div class="empty">Could not load the inbox. ${esc(res.data?.error || '')}<br><br><a class="btn ghost small-btn" href="#/">Home</a></div>`;
    return;
  }

  const { threads, unread } = res.data;
  setUnreadTitle(unread || 0);

  if (openId) return renderAdminThread(openId, threads);

  app.innerHTML = `
    <div class="fade-in">
      <div class="admin-head">
        <h1>Inbox</h1>
        ${unread ? `<span class="pill">${unread} new</span>` : ''}
        <button class="icon-btn" id="logout" title="Sign out" aria-label="Sign out">⏏</button>
        <a class="icon-btn" href="#/" title="View public page" aria-label="Public page">↗</a>
      </div>
      ${
        threads.length
          ? `<div class="list" id="list">
              ${threads
                .map(
                  (t) => `
                <a class="row-item ${t.unread ? 'unread' : ''}" href="#/admin/${t.id}">
                  <div class="initial">${esc((t.name || 'A').slice(0, 1))}</div>
                  <div class="body">
                    <div class="top"><b>${esc(t.name || 'Anonymous')}</b><time>${listTime(t.last_at)}</time></div>
                    <div class="snippet">${t.preview_sender === 'owner' ? '<span class="muted">You:</span> ' : ''}${esc(t.preview || '')}</div>
                  </div>
                  ${t.unread ? `<span class="badge">${t.unread}</span>` : ''}
                </a>`
                )
                .join('')}
            </div>`
          : `<div class="empty"><span class="big">📭</span>No messages yet.<br />Share your page and they'll land here.</div>`
      }
    </div>`;

  document.getElementById('logout').addEventListener('click', async () => {
    await api('/api/admin/logout', { method: 'POST' });
    renderAdmin(null);
  });

  openStream('/api/stream', {
    threads: () => renderAdmin(null),
    message: () => renderAdmin(null),
    read: () => {},
  });
}

async function renderAdminThread(id, list) {
  const res = await api('/api/admin/threads/' + id);
  if (!res.ok) {
    app.innerHTML = `<div class="empty">Conversation not found.<br><br><a class="btn ghost small-btn" href="#/admin">Back to inbox</a></div>`;
    return;
  }
  const thread = res.data;
  document.title = `${thread.name} · Inbox`;

  app.innerHTML = `
    <div class="thread fade-in">
      <div class="thread-head">
        <a class="icon-btn" href="#/admin" aria-label="Back">‹</a>
        <div class="initial">${esc((thread.name || 'A').slice(0, 1))}</div>
        <div class="title">
          <b>${esc(thread.name)}</b>
          <span><span class="live"><i></i>live</span> · ${thread.messages.filter((m) => m.sender === 'guest').length} from them</span>
        </div>
        <button class="icon-btn" id="del" aria-label="Delete conversation" title="Delete conversation">🗑</button>
      </div>
      <div class="messages" id="messages">${bubblesHtml(thread.messages, 'owner')}</div>
      <form class="composer" id="composer">
        <textarea id="input" rows="1" maxlength="4000" placeholder="Reply…"></textarea>
        <button class="send" type="submit" aria-label="Send reply">
          <svg viewBox="0 0 24 24"><path d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z"/></svg>
        </button>
      </form>
    </div>`;

  const box = document.getElementById('messages');
  const input = document.getElementById('input');
  const form = document.getElementById('composer');

  scrollBottom(box);
  input.addEventListener('input', () => autoGrow(input));
  if (window.matchMedia('(hover: hover)').matches) input.focus({ preventScroll: true });

  document.getElementById('del').addEventListener('click', async () => {
    if (!confirm(`Delete the conversation with ${thread.name}? This cannot be undone.`)) return;
    const r = await api('/api/admin/threads/' + id, { method: 'DELETE' });
    if (!r.ok) return toast('Could not delete');
    location.hash = '#/admin';
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    const btn = form.querySelector('.send');
    btn.disabled = true;
    const r = await api(`/api/threads/${id}/messages`, { method: 'POST', body: JSON.stringify({ body: text }) });
    btn.disabled = false;
    if (!r.ok) return toast(r.data?.error || 'Reply did not send');
    input.value = '';
    autoGrow(input);
    await refresh();
    scrollBottom(box, true);
  });

  async function refresh() {
    const r = await api('/api/admin/threads/' + id);
    if (!r.ok) return;
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
    box.innerHTML = bubblesHtml(r.data.messages, 'owner');
    if (nearBottom) scrollBottom(box, true);
  }

  openStream('/api/stream', {
    message: (ev) => {
      try {
        if (JSON.parse(ev.data).thread === id) refresh();
      } catch {
        refresh();
      }
    },
    threads: () => {},
  });
}

/* ------------------------------------------------------------------ boot -- */
function syncViewportHeight() {
  const h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  document.documentElement.style.setProperty('--vh', Math.round(h) + 'px');
}
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncViewportHeight);
}
window.addEventListener('resize', syncViewportHeight);
syncViewportHeight();

(async function boot() {
  try {
    const r = await api('/api/config');
    if (r.ok) CFG = { ...CFG, ...r.data };
  } catch {}
  document.title = CFG.title;
  const meta = document.createElement('meta');
  meta.name = 'description';
  meta.content = CFG.tagline;
  document.head.appendChild(meta);
  render();
})();
