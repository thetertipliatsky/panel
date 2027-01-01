// Чиста логіка панелі: параметри адреси, знімок, стани ліцензій, пакет дій. Без DOM і мережі.

const MAX_OPS = 50;
const MAX_PACKET = 4096;
const MAX_NAME = 48;
const D_RE = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)@([A-Za-z0-9_./-]+):([A-Za-z0-9_./-]+)$/;
const RANK = { restore: 0, rel: 1, seats: 2, back: 4, name: 5, date: 5, ext: 5, 'ph+': 5, 'ph-': 5,
  'adm+': 5, 'adm-': 5, revoke: 6, del: 7, new: 8, freeze: 9 };
const LICENCE_OPS = ['name', 'seats', 'date', 'ext', 'ph+', 'ph-', 'adm+', 'adm-', 'rel', 'back', 'revoke', 'restore', 'del'];

// ---- адреса ----

function parseShelf(d) {
  if (typeof d !== 'string' || d.includes('..')) return null;
  const m = D_RE.exec(d);
  return m ? { owner: m[1], repo: m[2], branch: m[3], path: m[4] } : null;
}

function shelfUrl(d) {
  const p = parseShelf(d);
  if (!p) return null;
  const path = p.path.split('/').filter(Boolean).map(encodeURIComponent).join('/');
  return 'https://api.github.com/repos/' + encodeURIComponent(p.owner) + '/' + encodeURIComponent(p.repo) +
    '/contents/' + path + '?ref=' + encodeURIComponent(p.branch);
}

// boot: { hash, search }; saved: масив збережених об'єктів; config: PANEL_CONFIG.
function readParams(boot, saved, config) {
  const current = [boot && boot.hash, boot && boot.search].filter(x => typeof x === 'string');
  const stored = (Array.isArray(saved) ? saved : [saved]).filter(x => x && typeof x === 'object');
  const conf = config && parseShelf(config.d) ? config.d : null;
  const inStrings = re => {
    for (const s of current) { const m = re.exec(s); if (m) return m[1]; }
    return null;
  };
  const inSaved = key => {
    for (const o of stored) if (typeof o[key] === 'string') return o[key];
    return null;
  };
  const goodS = s => (s && /^[A-Za-z0-9_-]+$/.test(s) ? s : null);
  const goodD = d => {
    if (!d || !parseShelf(d)) return null;
    if (!conf) return d;
    const a = parseShelf(d), b = parseShelf(conf);
    // чужий репозиторій в адресі не переводить панель на чужий файл
    return (a.owner + '/' + a.repo).toLowerCase() === (b.owner + '/' + b.repo).toLowerCase() ? d : conf;
  };
  const decoded = raw => { try { return raw === null ? null : decodeURIComponent(raw); } catch (e) { return null; } };

  let v = goodS(inStrings(/(?:^|[#?&])s=([A-Za-z0-9_-]+)/));
  if (v) return { s: v };
  v = goodD(decoded(inStrings(/(?:^|[#?&])d=([^#?&]+)/)));
  if (v) return { d: v };
  v = goodS(inSaved('s'));
  if (v) return { s: v };
  v = goodD(inSaved('d'));
  if (v) return { d: v };
  return conf ? { d: conf } : {};
}

// ---- знімок ----

const arr = x => (Array.isArray(x) ? x : []);

// Приводить знімок до передбачуваного вигляду; кидає Error('version').
function parseSnapshot(text) {
  let doc;
  try { doc = JSON.parse(text); } catch (e) { throw new Error('version'); }
  if (!doc || typeof doc !== 'object' || doc.v !== 1 || !Array.isArray(doc.u)) throw new Error('version');
  for (const k of ['bad', 'rq', 'lg']) doc[k] = arr(doc[k]);
  const lim = doc.lim && typeof doc.lim === 'object' ? doc.lim : {};
  doc.lim = { ms: lim.ms | 0 || 1000, md: lim.md | 0 || 366, tm: arr(lim.tm) };
  doc.cut = doc.cut | 0;
  for (const u of doc.u) {
    if (!u || typeof u !== 'object') throw new Error('version');
    u.ph = arr(u.ph);
    u.fr = arr(u.fr);
    u.ad = arr(u.ad);
    if (u.np === undefined) u.pl = arr(u.pl);
  }
  return doc;
}

async function decodeSnapshot(bytes, flags) {
  let data = bytes;
  if (flags & 1) {
    const unzip = typeof require === 'function' ? require('./crypt.js').gunzip : gunzip;
    try { data = await unzip(bytes); } catch (e) { throw new Error('format'); }
  }
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch (e) { throw new Error('version'); }
  return parseSnapshot(text);
}

// ---- дати, стани, пошук ----

function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function isDate(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && addDays(s, 0) === s;
}

function humanDate(s) {
  return isDate(s) ? s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4) : String(s || '');
}

// День знімка, але не раніше за UTC-дату пристрою.
function effectiveDay(day, nowSec) {
  const dev = new Date(nowSec * 1000).toISOString().slice(0, 10);
  return isDate(day) && day > dev ? day : dev;
}

function licenceState(u, day) {
  if (u.rv !== undefined) return 'revoked';
  if (u.to < day) return 'expired';
  return u.to <= addDays(day, 14) ? 'expiring' : 'ok';
}

// state: all | active | expiring | expired | revoked
function filterLicences(list, query, state, day) {
  const q = String(query || '').trim().toLowerCase();
  const num = /^№?\s*(\d+)$/.exec(q);
  const digits = /^[+№]?[\d\s()-]+$/.test(q) ? q.replace(/\D/g, '') : '';
  return list.filter(u => {
    const s = licenceState(u, day);
    if (state === 'active' && s !== 'ok' && s !== 'expiring') return false;
    if ((state === 'expiring' || state === 'expired' || state === 'revoked') && s !== state) return false;
    if (!q) return true;
    if (num && u.n === Number(num[1])) return true;
    if (digits.length >= 3) {
      const phones = [...(u.ph || []), ...(u.pl || []).map(p => p.p || ''), ...(u.fr || []).map(f => f[2] || '')];
      if (phones.some(p => p.replace(/\D/g, '').includes(digits))) return true;
    }
    const names = [u.nm || '', ...(u.pl || []).map(p => p.l || ''), ...(u.fr || []).map(f => f[1] || '')];
    return names.some(x => x.toLowerCase().includes(q));
  });
}

function extendPreview(u, days, day, md) {
  const base = u.to >= day ? u.to : day;
  const want = addDays(base, days), max = addDays(day, md);
  const to = want < max ? want : max;
  return { to, ok: to > u.to, capped: want > max };
}

// ---- введення ----

function normalizePhone(s) {
  let p = String(s || '').replace(/[\s()-]/g, '');
  if (/^0\d{9}$/.test(p)) p = '+38' + p;
  else if (/^380\d{9}$/.test(p)) p = '+' + p;
  return /^\+[0-9]{10,15}$/.test(p) ? p : null;
}

function utf8Length(s) {
  return new TextEncoder().encode(s).length;
}

// Повертає null або пояснення, чому назву не прийнято.
function nameError(s) {
  if (/[\x00-\x1f\x7f]/.test(s)) return 'У назві є зайві знаки. Напишіть її одним рядком.';
  if (utf8Length(s) > MAX_NAME) return 'Назва задовга: приблизно до 24 літер.';
  return null;
}

// ---- кошик ----

function opKey(op) {
  const code = op[0];
  if (code === 'name' || code === 'seats') return code + ':' + op[1];
  if (code === 'date' || code === 'ext') return 'term:' + op[1];
  if (code === 'adm+' || code === 'adm-') return 'adm:' + op[1] + ':' + op[4];
  return JSON.stringify(op);
}

function buildPacket(c, cart) {
  const ops = cart.map((op, i) => [op, i])
    .sort((a, b) => RANK[a[0][0]] - RANK[b[0][0]] || a[1] - b[1])
    .map(x => x[0]);
  return JSON.stringify({ v: 1, c, ops });
}

// Заміна того самого йде в кінець. error: 'full'.
function addOp(cart, op, c = Number.MAX_SAFE_INTEGER) {
  const key = opKey(op);
  let next = cart.filter(x => opKey(x) !== key);
  // знятий номер уже не може бути адміністратором
  if (op[0] === 'ph-') next = next.filter(x => !adminOpFor(x, op[1], op[4]));
  next.push(op);
  // номер додається раніше, ніж стає адміністратором: бот виконує в порядку пакета
  if (op[0] === 'ph+') next = [...next.filter(x => !adminOpFor(x, op[1], op[4])), ...next.filter(x => adminOpFor(x, op[1], op[4]))];
  if (next.length > MAX_OPS || utf8Length(buildPacket(c, next)) > MAX_PACKET) return { ok: false, cart, error: 'full' };
  return { ok: true, cart: next };
}

// Без доданого номера його адміністраторство теж не має сенсу.
function removeOp(cart, op) {
  const key = opKey(op);
  return cart.filter(x => opKey(x) !== key && !(op[0] === 'ph+' && adminOpFor(x, op[1], op[4])));
}

const adminOpFor = (op, n, phone) => (op[0] === 'adm+' || op[0] === 'adm-') && op[1] === n && op[4] === phone;

const isAdmin = (u, phone) => (u.ad || []).includes(u.ph.indexOf(phone));

const licence = (doc, n) => doc.u.find(u => u.n === n);

// Прибирає з кошика дії, які новий знімок зробив неправильними.
function rebaseCart(cart, doc) {
  const keep = [], dropped = [];
  for (const op of cart) {
    let good = !doc.fz;
    if (good && LICENCE_OPS.includes(op[0])) {
      const u = licence(doc, op[1]);
      good = !!u && u.v === op[2] && u.h === op[3] && !u.dm;
    }
    (good ? keep : dropped).push(op);
  }
  return { cart: keep, dropped };
}

// Місця з урахуванням кошика.
function seatPlan(u, cart) {
  const places = u.pl || [];
  const used = u.pl ? places.length : u.np | 0;
  const mine = cart.filter(op => op[1] === u.n && LICENCE_OPS.includes(op[0]));
  const rel = mine.filter(op => op[0] === 'rel');
  const back = mine.filter(op => op[0] === 'back');
  const seatsOp = mine.find(op => op[0] === 'seats');
  const seats = seatsOp ? seatsOp[4] : u.s;
  const usedAfter = used - rel.length + back.length;
  return { used, seats, usedAfter, seatsOp, minSeats: Math.max(1, usedAfter), freeForBack: seats - usedAfter };
}

// Суперечності, які з'являються, коли з кошика прибрали одну з пов'язаних дій.
function cartWarnings(cart, doc) {
  const out = [];
  for (const u of doc.u) {
    if (!cart.some(op => op[1] === u.n && LICENCE_OPS.includes(op[0]))) continue;
    const p = seatPlan(u, cart), t = '№' + u.n + ': ';
    if (p.seatsOp && p.seats < p.minSeats) out.push(t + 'місць менше, ніж зайнято (' + p.usedAfter + ').');
    if (cart.some(op => op[0] === 'back' && op[1] === u.n) && p.freeForBack < 0)
      out.push(t + 'немає вільного місця для повернення.');
  }
  // нова ліцензія йде в пакеті останньою: номер міг дістатися чинній уже після того, як її додали
  for (const op of cart) {
    const holder = op[0] === 'new' && phoneHolder(doc, cart, op[1]);
    if (holder) out.push('Нова ліцензія на ' + op[1] + ': цей номер дістає ' + licenceTitle(holder, holder.n) + '.');
  }
  return out;
}

// Чи буде ліцензія невідкликаною після пакета і з якими номерами.
const liveAfter = (u, cart) => (u.rv === undefined || cart.some(op => op[1] === u.n && op[0] === 'restore')) &&
  !cart.some(op => op[1] === u.n && (op[0] === 'revoke' || op[0] === 'del'));

function phonesAfter(u, cart) {
  let phones = u.ph;
  for (const op of cart) {
    if (op[1] !== u.n) continue;
    if (op[0] === 'ph-') phones = phones.filter(p => p !== op[4]);
    else if (op[0] === 'ph+') phones = [...phones, op[4]];
  }
  return phones;
}

// Не відмова: номер, який пакет (ph+ чи restore) залишає в кількох чинних ліцензіях. Бот це дозволяє.
function cartNotes(cart, doc) {
  const out = [], seen = new Set();
  for (const op of cart) {
    const u = (op[0] === 'ph+' || op[0] === 'restore') && licence(doc, op[1]);
    if (!u) continue;
    for (const phone of op[0] === 'ph+' ? [op[4]] : phonesAfter(u, cart)) {
      if (seen.has(phone)) continue;
      const holders = doc.u.filter(x => liveAfter(x, cart) && phonesAfter(x, cart).includes(phone));
      if (holders.length < 2) continue;
      seen.add(phone);
      out.push('Номер ' + phone + ' буде в кількох ліцензіях: ' + holders.map(x => licenceTitle(x, x.n)).join(', ') +
        '. Людина тоді вибиратиме.');
    }
  }
  return out;
}

// Ліцензія, через яку бот відмовить у новій на цей номер: чинна після інших дій пакета.
function phoneHolder(doc, cart, phone) {
  return doc.u.find(u => liveAfter(u, cart) && phonesAfter(u, cart).includes(phone));
}

function licenceTitle(u, n) {
  if (!u) return '№' + n;
  return '№' + u.n + (u.nm ? ' «' + u.nm + '»' : ' (без назви)');
}

// Дія словами для кошика й картки.
function describeOp(op, doc) {
  const code = op[0];
  if (code === 'new') return 'Нова ліцензія: ' + op[1] + (op[4] ? ', «' + op[4] + '»' : '') + ', місць ' + op[2] + ', до ' + humanDate(op[3]);
  if (code === 'freeze') return 'Заморозити всі зміни';
  const u = licence(doc, op[1]), x = op[4];
  const seat = () => {
    const p = u && (u.pl || []).find(q => q.n === x);
    const f = u && (u.fr || []).find(q => q[0] === x);
    const label = (p && p.l) || (f && f[1]);
    return 'місце ' + x + (label ? ' «' + label + '»' : '');
  };
  const text = {
    name: () => (x ? 'назва «' + x + '»' : 'прибрати назву'),
    seats: () => 'місць: ' + x,
    date: () => 'строк до ' + humanDate(x),
    ext: () => 'продовжити на ' + x + ' дн.',
    'ph+': () => 'додати номер ' + x,
    'ph-': () => 'зняти номер ' + x,
    'adm+': () => 'зробити ' + x + ' адміністратором',
    'adm-': () => 'зняти адміністратора з ' + x,
    rel: () => 'звільнити ' + seat(),
    back: () => 'повернути ' + seat(),
    revoke: () => 'ВІДКЛИКАТИ ліцензію',
    restore: () => 'повернути відкликану ліцензію',
    del: () => 'видалити порожню ліцензію',
  }[code];
  return licenceTitle(u, op[1]) + ': ' + (text ? text() : code);
}

// ---- кольори Telegram ----

function contrast(a, b) {
  const lum = hex => {
    const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map(v => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const x = lum(a), y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

// base: власні кольори сторінки (--bg тощо). Повертає лише заміни, з якими контраст тексту не нижчий за 4.5.
function themeOverrides(scheme, params, base) {
  const p = params || {}, out = {};
  const hex = x => typeof x === 'string' && /^#[0-9a-fA-F]{6}$/.test(x);
  const surfaces = c => [c.bg, c.surface, c.raised];
  const readable = (color, list) => list.every(s => contrast(color, s) >= 4.5);
  const now = { ...base };
  // у темній темі лишається гама програми; у світлій беремо фон і текст Telegram
  if (scheme === 'light' && hex(p.bg_color) && hex(p.text_color)) {
    const next = { ...now, bg: p.bg_color, text: p.text_color };
    if (hex(p.secondary_bg_color)) next.surface = p.secondary_bg_color;
    if (hex(p.hint_color) && readable(p.hint_color, surfaces(next))) next.muted = p.hint_color;
    const all = ['text', 'muted', 'warn', 'bad', 'ok', 'accent'];
    if (all.every(k => readable(next[k], surfaces(next)))) {
      for (const k of ['bg', 'surface', 'text', 'muted']) if (next[k] !== now[k]) out[k] = now[k] = next[k];
    }
  }
  if (hex(p.button_color) && hex(p.button_text_color) && contrast(p.button_color, p.button_text_color) >= 4.5 &&
      readable(p.button_color, surfaces(now))) {
    out.accent = p.button_color;
    out['on-accent'] = p.button_text_color;
  }
  return out;
}

if (typeof module !== 'undefined') module.exports = {
  MAX_OPS, MAX_PACKET, MAX_NAME, parseShelf, shelfUrl, readParams, parseSnapshot, decodeSnapshot, addDays, isDate,
  humanDate, effectiveDay, licenceState, filterLicences, extendPreview, normalizePhone, utf8Length, nameError,
  opKey, buildPacket, addOp, removeOp, rebaseCart, seatPlan, cartWarnings, cartNotes, isAdmin, phoneHolder, licenceTitle,
  describeOp,
  contrast, themeOverrides,
};
