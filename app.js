const $ = (id) => document.getElementById(id);
const DONE = ['completed', 'failed', 'cancelled', 'expired'];
let cfg, session, models = [], preset = 'none', image = null, thumb = null, timer, refreshing;

const load = () => { try { return JSON.parse(localStorage.getItem('rf_session')); } catch { return null; } };
const save = (s) => {
  session = s;
  try { s ? localStorage.setItem('rf_session', JSON.stringify(s)) : localStorage.removeItem('rf_session'); } catch {}
};
const say = (text) => { $('msg').textContent = text || ''; $('msg').hidden = !text; if (text) scrollTo(0, 0); };

async function auth(path, body) {
  const r = await fetch(`${cfg.url}/auth/v1/${path}`, {
    method: 'POST', headers: { apikey: cfg.key, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.msg || j.error_description || 'Sign in failed');
  return j;
}
const keep = (j) => save({ access: j.access_token, refresh: j.refresh_token, expires: Date.now() + j.expires_in * 1000 });

async function token() {
  if (!session) throw new Error('Sign in first');
  if (Date.now() > session.expires - 60000) {
    refreshing ||= auth('token?grant_type=refresh_token', { refresh_token: session.refresh })
      .then(keep, (e) => { save(null); show('auth'); throw e; })
      .finally(() => { refreshing = null; });
    await refreshing;
  }
  return session.access;
}
async function api(action, { method = 'GET', body, query = '' } = {}) {
  const r = await fetch(`/api/app?a=${action}${query}`, {
    method,
    headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}
async function db(path, opts = {}) {
  const r = await fetch(cfg.url + path, {
    ...opts,
    headers: { apikey: cfg.key, Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' },
  });
  const t = await r.text();
  if (!r.ok) throw new Error('Could not reach your library');
  return t ? JSON.parse(t) : null;
}

function show(view) {
  clearTimeout(timer);
  for (const id of ['auth', 'create', 'chat', 'library', 'settings']) $(id).hidden = id !== view;
  $('nav').hidden = view === 'auth';
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.dataset.view === view));
  if (view === 'library') library().catch((e) => say(e.message));
  if (view === 'settings') keyState().catch((e) => say(e.message));
}

function options(el, list, label = (x) => x) {
  el.replaceChildren(...list.map((v) => new Option(label(v), v)));
  el.disabled = !list.length;
  if (!list.length) el.append(new Option('Auto', ''));
}
function syncModel() {
  const m = models.find((x) => x.id === $('model').value);
  if (!m) return;
  options($('duration'), m.durations, (d) => `${d}s`);
  options($('resolution'), m.resolutions);
  options($('ratio'), m.ratios);
  const prices = Object.entries(m.pricing).map(([k, v]) => `${k.replaceAll('_', ' ')}: ${v}`);
  $('price').textContent = prices.length ? `OpenRouter price list (USD): ${prices.join(' · ')}` : '';
}
function fillModels() {
  const list = models.filter((m) => (image ? m.image : !m.needsImage));
  const current = $('model').value;
  $('model').replaceChildren(...list.map((m) => new Option(m.name, m.id)));
  if (list.some((m) => m.id === current)) $('model').value = current;
  syncModel();
}

function resize(img, max, q) {
  const s = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', q);
}
function setImage(data) {
  image = data;
  if (data) $('preview').src = data; else { thumb = null; $('file').value = ''; }
  $('preview').hidden = $('clearImg').hidden = !data;
  $('dropText').hidden = !!data;
  fillModels();
}
$('file').onchange = async () => {
  const f = $('file').files[0];
  if (!f) return;
  try {
    const img = await createImageBitmap(f);
    thumb = resize(img, 320, 0.7);
    setImage(resize(img, 1280, 0.85));
  } catch { say('Could not read that image'); }
};
$('clearImg').onclick = () => setImage(null);
$('model').onchange = syncModel;

$('genForm').onsubmit = async (e) => {
  e.preventDefault();
  $('go').disabled = true; say('');
  try {
    await api('generate', { method: 'POST', body: {
      prompt: $('prompt').value, model: $('model').value, preset, image, thumb,
      duration: $('duration').value, resolution: $('resolution').value, aspect_ratio: $('ratio').value,
    } });
    show('library');
    say('Video queued. It usually takes a few minutes; keep the Library open to save it.');
  } catch (err) { say(err.message); }
  $('go').disabled = false;
};

function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter(Boolean));
  return n;
}
async function card(v) {
  let media = v.thumb && el('img', { src: v.thumb, alt: '' });
  let link;
  if (v.video_path) {
    try {
      const { signedURL } = await db(`/storage/v1/object/sign/videos/${v.video_path}`, { method: 'POST', body: '{"expiresIn":3600}' });
      const url = `${cfg.url}/storage/v1${signedURL}`;
      media = el('video', { src: url, controls: true, playsInline: true, preload: 'metadata' });
      link = el('a', { href: `${url}&download=linc-ai.mp4`, textContent: 'Download' });
    } catch {}
  }
  const remove = el('button', { className: 'ghost', textContent: 'Delete', onclick: async () => {
    if (!confirm('Delete this video?')) return;
    try {
      if (v.video_path) await db(`/storage/v1/object/videos/${v.video_path}`, { method: 'DELETE' });
      await db(`/rest/v1/videos?id=eq.${v.id}`, { method: 'DELETE' });
      show('library');
    } catch (err) { say(err.message); }
  } });
  return el('article', { className: 'clip' }, media, el('div', { className: 'body' },
    el('div', { className: 'status', textContent: v.status.replace('_', ' ') + (v.cost != null ? ` · $${v.cost}` : '') }),
    el('div', { textContent: v.prompt }),
    el('div', { className: 'note', textContent: v.model }),
    v.error && el('div', { className: 'note', textContent: v.error }),
    el('div', { className: 'actions' }, link, remove)));
}
let drawn = '';
async function library(polling) {
  if (!polling) drawn = '';
  let rows = await db('/rest/v1/videos?select=*&order=created_at.desc&limit=50');
  const open = rows.filter((v) => !DONE.includes(v.status) && v.job_id);
  const fresh = await Promise.all(open.map((v) => api('status', { query: `&id=${v.id}` }).catch((e) => { say(e.message); return v; })));
  rows = rows.map((v) => fresh.find((f) => f.id === v.id) || v);
  if ($('library').hidden) return;
  const state = JSON.stringify(rows.map((v) => [v.id, v.status, v.video_path]));
  if (state !== drawn) {
    const cards = await Promise.all(rows.map(card));
    $('grid').replaceChildren(...(cards.length ? cards : [el('p', { className: 'note', textContent: 'No videos yet. Make your first one in Video.' })]));
    drawn = state;
  }
  clearTimeout(timer);
  if (rows.some((v) => !DONE.includes(v.status) && v.job_id)) timer = setTimeout(() => library(true).catch((e) => say(e.message)), 15000);
}

async function keyState() {
  const { hint } = await api('key');
  $('keyState').textContent = hint ? `Saved: ${hint}` : 'No key saved yet. Add one to start generating.';
  $('removeKey').hidden = !hint;
  return hint;
}
$('keyForm').onsubmit = async (e) => {
  e.preventDefault(); say('');
  try {
    await api('key', { method: 'POST', body: { key: $('key').value } });
    $('key').value = ''; await keyState(); say('Key saved');
  } catch (err) { say(err.message); }
};
$('removeKey').onclick = async () => { try { await api('key', { method: 'DELETE' }); await keyState(); } catch (e) { say(e.message); } };

// Text and code
let history_ = [], abort;
function paint(node, text) {
  // Fenced code becomes a copyable block; everything is inserted as text, never as HTML.
  const parts = text.split(/^```[^\n]*$\n?/m);
  node.replaceChildren(...parts.map((part, i) => {
    if (i % 2 === 0) return document.createTextNode(part);
    const copy = el('button', { type: 'button', textContent: 'Copy', onclick: () => navigator.clipboard.writeText(part).then(() => (copy.textContent = 'Copied'), () => say('Could not copy')) });
    return el('div', {}, el('pre', { textContent: part }), copy);
  }));
}
function syncText() {
  const m = textModels.find((x) => x.id === $('textModel').value);
  const per = (v) => (Number(v) >= 0 ? `$${+(v * 1e6).toFixed(3)}` : 'varies');
  $('textPrice').textContent = m ? `Per million tokens: ${per(m.input)} in, ${per(m.output)} out` : '';
}
let textModels = [];
function fillTextModels(list) {
  textModels = list;
  $('textModel').replaceChildren(...list.map((m) => new Option(m.name, m.id)));
  if (list.some((m) => m.id === 'openrouter/auto')) $('textModel').value = 'openrouter/auto';
  syncText();
}
$('textModel').onchange = syncText;
$('newChat').onclick = () => { abort?.abort(); history_ = []; $('thread').replaceChildren(); };
$('stop').onclick = () => abort?.abort();
$('chatForm').onsubmit = async (e) => {
  e.preventDefault();
  const content = $('chatInput').value.trim();
  if (!content || abort) return;
  say('');
  const mine = el('div', { className: 'turn user', textContent: content });
  const reply = el('div', { className: 'turn', textContent: 'Thinking…' });
  $('thread').append(mine, reply);
  $('chatInput').value = '';
  $('send').disabled = true; $('stop').hidden = false;
  const control = (abort = new AbortController());
  const thread = history_;
  let text = '';
  try {
    const r = await fetch('/api/app?a=chat', {
      method: 'POST', signal: control.signal,
      headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: $('textModel').value, mode: $('mode').value, messages: [...thread, { role: 'user', content }] }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Request failed (${r.status})`);
    const reader = r.body.getReader(), decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      paint(reply, text);
    }
  } catch (err) {
    if (err.name !== 'AbortError') say(err.message);
  }
  if (text) thread.push({ role: 'user', content }, { role: 'assistant', content: text });
  else { mine.remove(); reply.remove(); $('chatInput').value = content; }
  abort = null;
  $('send').disabled = false; $('stop').hidden = true;
};

// Google, Apple and GitHub sign-in (OAuth with PKCE)
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
document.querySelectorAll('[data-provider]').forEach((button) => (button.onclick = async () => {
  const provider = button.dataset.provider;
  say('');
  try {
    const r = await fetch(`${cfg.url}/auth/v1/settings`, { headers: { apikey: cfg.key } });
    if (!(await r.json()).external?.[provider]) return say(`${button.textContent.replace('Continue with ', '')} sign-in is not switched on yet in Supabase.`);
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
    localStorage.setItem('rf_verifier', verifier);
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    location.assign(`${cfg.url}/auth/v1/authorize?${new URLSearchParams({ provider, redirect_to: location.origin, code_challenge: challenge, code_challenge_method: 's256' })}`);
  } catch { say('Could not start sign-in. Check your connection and that browser storage is allowed.'); }
}));
async function finishOAuth() {
  const q = new URLSearchParams(location.search), h = new URLSearchParams(location.hash.slice(1));
  const code = q.get('code'), problem = q.get('error_description') || h.get('error_description');
  if (!code && !problem) return;
  history.replaceState(null, '', location.pathname);
  if (problem) throw new Error(problem);
  let verifier;
  try { verifier = localStorage.getItem('rf_verifier'); localStorage.removeItem('rf_verifier'); } catch {}
  if (!verifier) throw new Error('Sign-in expired. Try again in the same browser.');
  keep(await auth('token?grant_type=pkce', { auth_code: code, code_verifier: verifier }));
}

async function enter() {
  say('');
  show('create');
  if (!(await keyState())) { show('settings'); say('Add your OpenRouter API key to start'); }
}
$('authForm').onsubmit = async (e) => {
  e.preventDefault(); say('');
  const body = { email: $('email').value, password: $('password').value };
  try {
    if (e.submitter?.value === 'up') {
      const j = await auth(`signup?redirect_to=${encodeURIComponent(location.origin)}`, body);
      if (!j.access_token) return say('Check your email to confirm the account, then sign in.');
      keep(j);
    } else keep(await auth('token?grant_type=password', body));
    await enter();
  } catch (err) { say(err.message); }
};
$('signOut').onclick = () => { $('newChat').click(); save(null); $('grid').replaceChildren(); setImage(null); $('prompt').value = ''; say(''); show('auth'); };
document.querySelectorAll('.tab').forEach((t) => (t.onclick = () => { say(''); show(t.dataset.view); }));

(async () => {
  try {
    const get = async (a) => { const r = await fetch(`/api/app?a=${a}`); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
    cfg = await get('config');
    $('presets').append(...Object.entries(cfg.presets).map(([id, [name]]) => {
      const b = el('button', { type: 'button', textContent: name });
      b.setAttribute('aria-pressed', id === preset);
      b.onclick = () => { preset = id; [...$('presets').children].forEach((c) => c.setAttribute('aria-pressed', c === b)); };
      return b;
    }));
    get('models').then((m) => { models = m; fillModels(); }, (e) => say(e.message));
    get('textmodels').then(fillTextModels, (e) => say(e.message));
    session = load();
    let problem;
    try { await finishOAuth(); } catch (e) { problem = e.message; }
    if (session) await enter(); else show('auth');
    if (problem) say(problem);
  } catch (e) { say(e.message); }
})();
