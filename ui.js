// Інтерфейс панелі. Дані знімка потрапляють на сторінку лише як текст (textContent, value).
(function () {
  'use strict';
  // Старий рушій не розібрав модулі: лишаємо статичний текст з index.html.
  if (typeof openContainer !== 'function' || typeof readParams !== 'function') return;

  const tg = (window.Telegram && window.Telegram.WebApp) || null;
  const inTelegram = !!tg && !!tg.platform && tg.platform !== 'unknown';
  // sendData є лише в кнопки клавіатури, а в неї initData порожній. Інший запуск: тільки перегляд.
  const canSend = inTelegram && !tg.initData;
  const VIEW_ONLY = inTelegram
    ? 'Панель відкрито не кнопкою «Панель»: лише перегляд, надсилання неможливе. Відкрийте її кнопкою «Панель» під полем повідомлення в чаті бота.'
    : 'Відкрито поза Telegram: лише перегляд, надсилання неможливе.';
  const root = document.documentElement;
  const app = document.getElementById('app');
  const live = document.getElementById('live');
  const PW_RE = /^[\x21-\x7e]{32,}$/;
  const STATE_TEXT = { ok: 'чинна', expiring: 'скоро закінчиться', expired: 'строк минув', revoked: 'відкликана' };
  const KIND_TEXT = { new: 'Нова ліцензія', hw: 'Комп’ютер змінився', off: 'Код без інтернету' };

  const S = {
    params: {}, password: null, doc: null, cart: [], view: { name: 'list' }, query: '', filter: 'all',
    notice: null, sentClosed: false, sent: false, lastTry: 0, lastBytes: null, shelfAt: 0, shelfError: null, blockAuto: false, busy: false,
    drafts: {}, atLock: false, listScroll: 0,
  };

  const now = () => Math.floor(Date.now() / 1000);
  const version = v => !!tg && typeof tg.isVersionAtLeast === 'function' && tg.isVersionAtLeast(v);
  const quiet = fn => { try { return fn(); } catch (e) { return null; } };

  // ---- DOM ----

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid === null || kid === undefined || kid === false) continue;
      el.appendChild(typeof kid === 'object' ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  const ICONS = {
    back: 'M15 5l-7 7 7 7', plus: 'M12 5v14M5 12h14', warn: 'M12 4l9 16H3zM12 10v4M12 17v.5',
    box: 'M4 7l8-4 8 4v10l-8 4-8-4zM4 7l8 4 8-4M12 11v10', refresh: 'M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5',
    list: 'M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM8 9h8M8 12h8M8 15h5',
    requests: 'M4 13l3-8h10l3 8v6H4zM4 13h5a3 3 0 0 0 6 0h5', log: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v4l3 2',
    more: 'M6 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0zM13 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0zM20 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0z',
  };

  function icon(name) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    path.setAttribute('d', ICONS[name]);
    svg.appendChild(path);
    return svg;
  }

  // знак програми (AppMark): роутер і три пристрої на сітці 24
  function mark() {
    const ns = 'http://www.w3.org/2000/svg';
    const el = (tag, attrs) => {
      const node = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      return node;
    };
    const svg = el('svg', { viewBox: '0 0 24 24', class: 'mark', 'aria-hidden': 'true', focusable: 'false' });
    const rect = (cls, x, y, width, height, rx) => svg.appendChild(el('rect', { class: cls, x, y, width, height, rx }));
    rect('box', '0.5', '0.5', '23', '23', '5.5');
    svg.appendChild(el('path', { class: 'wire', d: 'M11 10h2v2h7v3h-2v-1h-5v1h-2v-1H6v1H4v-3h7z' }));
    rect('hub', '8', '4', '8', '6', '2');
    rect('pc-up', '2', '15', '6', '5', '1.5');
    rect('pc-down', '9', '15', '6', '5', '1.5');
    rect('pc-down', '16', '15', '6', '5', '1.5');
    return svg;
  }

  const button = (label, onclick, extra) => h('button', { type: 'button', onclick, ...extra }, label);

  let sayTimer = 0;
  function say(text) {
    live.textContent = '';
    // попереднє оголошення, яке ще чекає, вже застаріло й не має з'явитися поверх нового
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => { live.textContent = text; }, 30);
  }

  // lost: прибрані з пакета дії; поки таке повідомлення на екрані, оновлення його не замінює
  function note(text, bad, lost) {
    S.notice = text ? { text, bad: !!bad, lost } : null;
    if (text) say(text);
  }

  // відповідь на «Оновити»: повідомлення про прибрані дії важливіше
  function refreshNote(text) {
    if (!(S.notice && S.notice.lost)) note(text);
  }

  // ---- сховище пароля ----

  const local = {
    get: k => quiet(() => localStorage.getItem(k)),
    set: (k, v) => quiet(() => localStorage.setItem(k, v)),
    remove: k => quiet(() => localStorage.removeItem(k)),
  };

  function device(method, ...args) {
    const ds = inTelegram && version('9.0') ? tg.DeviceStorage : null;
    if (!ds) return Promise.resolve({ ok: false });
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve({ ok: false }), 2000);
      const done = (err, value) => { clearTimeout(timer); resolve(err ? { ok: false } : { ok: true, value }); };
      try { ds[method](...args, done); } catch (e) { done(true); }
    });
  }

  async function loadPassword() {
    const r = await device('getItem', 'nl_panel_key');
    if (r.ok && r.value) return r.value;
    const v = local.get('nl_panel_key');
    if (v && r.ok) await savePassword(v);
    return v;
  }

  async function savePassword(v) {
    const r = await device('setItem', 'nl_panel_key', v);
    if (r.ok) local.remove('nl_panel_key');
    else local.set('nl_panel_key', v);
  }

  async function forgetStored() {
    const keys = ['nl_panel_key', 'nl_panel_last', 'nl_panel_sent'];
    keys.forEach(k => local.remove(k));
    const results = await Promise.all(keys.map(k => device('removeItem', k)));
    // false: DeviceStorage є, але пароль із нього не стерся
    return !(inTelegram && version('9.0') && tg.DeviceStorage) || results[0].ok;
  }

  // ---- тема й вікно Telegram ----

  function applyTheme() {
    const scheme = (inTelegram && tg.colorScheme) ||
      (window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    root.setAttribute('data-scheme', scheme);
    const names = ['bg', 'surface', 'raised', 'text', 'muted', 'warn', 'bad', 'ok', 'accent', 'on-accent'];
    for (const n of names) root.style.removeProperty('--' + n);
    const css = getComputedStyle(root), base = {};
    for (const n of names) base[n] = css.getPropertyValue('--' + n).trim();
    const over = inTelegram ? themeOverrides(scheme, tg.themeParams, base) : {};
    for (const [k, v] of Object.entries(over)) root.style.setProperty('--' + k, v);
    if (inTelegram && version('6.1')) {
      quiet(() => tg.setBackgroundColor(over.bg || base.bg));
      // шапка сторінки має колір поверхні; довільний колір заголовка Telegram приймає з 6.9
      quiet(() => tg.setHeaderColor(version('6.9') ? over.surface || base.surface || over.bg || base.bg : over.bg || base.bg));
    }
  }

  // ---- на весь екран (Bot API 8.0) ----

  const canFull = () => inTelegram && version('8.0') && typeof tg.requestFullscreen === 'function';

  async function saveFull(on) {
    const v = on ? '1' : '0';
    const r = await device('setItem', 'nl_panel_full', v);
    if (!r.ok) local.set('nl_panel_full', v);
  }

  async function restoreFull() {
    if (!canFull()) return;
    const r = await device('getItem', 'nl_panel_full');
    const v = r.ok && r.value ? r.value : local.get('nl_panel_full');
    if (v === '1' && !tg.isFullscreen) quiet(() => tg.requestFullscreen());
  }

  const showFull = () => { if (S.doc && !S.atLock && S.view.name === 'more') render(); };

  function fullChanged() {
    saveFull(!!tg.isFullscreen);
    showFull();
  }

  function fullFailed(e) {
    if (e && e.error === 'ALREADY_FULLSCREEN') { showFull(); return; }
    saveFull(false);
    note('Режим на весь екран тут недоступний.', true);
    if (S.doc && !S.atLock) render();
  }

  function toggleFull() {
    const leave = !!tg.isFullscreen;
    try {
      if (leave) tg.exitFullscreen();
      else tg.requestFullscreen();
    } catch (e) { fullFailed(); }
  }

  function syncWindow() {
    if (!inTelegram) return;
    const dirty = S.cart.length > 0 && !S.sent;
    if (version('6.2')) quiet(() => (dirty ? tg.enableClosingConfirmation() : tg.disableClosingConfirmation()));
    if (version('7.7')) quiet(() => (dirty ? tg.disableVerticalSwipes() : tg.enableVerticalSwipes()));
    if (version('6.1') && tg.BackButton)
      quiet(() => (S.doc && S.view.name !== 'list' ? tg.BackButton.show() : tg.BackButton.hide()));
  }

  // ---- вікно підтвердження ----

  function ask({ title, text, ok, danger, word }) {
    return new Promise(resolve => {
      const input = word ? h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false' }) : null;
      const okButton = h('button', { type: 'submit', class: danger ? 'danger' : 'primary', disabled: !!word }, ok);
      if (input) input.addEventListener('input', () => { okButton.disabled = input.value.trim() !== word; });
      let answered = false;
      const finish = yes => {
        if (answered) return;
        answered = true;
        quiet(() => dialog.close());
        dialog.remove();
        resolve(yes);
      };
      const form = h('form', { onsubmit: e => { e.preventDefault(); if (!okButton.disabled) finish(true); } },
        h('h2', { id: 'dialog-title' }, title),
        [].concat(text).filter(Boolean).map(t => h('p', null, t)),
        input ? h('label', null, 'Щоб підтвердити, наберіть ' + word, input) : null,
        h('div', { class: 'buttons' }, button('Скасувати', () => finish(false)), okButton));
      const dialog = h('dialog', { 'aria-labelledby': 'dialog-title' }, form);
      dialog.addEventListener('cancel', e => { e.preventDefault(); finish(false); });
      document.body.appendChild(dialog);
      if (dialog.showModal) dialog.showModal();
      else dialog.setAttribute('open', '');
    });
  }

  // ---- кошик ----

  const locked = () => !canSend || !!S.doc.fz || S.sent;
  const today = () => effectiveDay(S.doc.day, now());
  const pending = test => S.cart.find(test);

  function add(op, done, draft) {
    if (!S.doc) return false;
    // вікно підтвердження могли відкрити ще до нового знімка
    if (locked() || !rebaseCart([op], S.doc).cart.length) {
      note(S.doc.fz ? 'Зміни заморожено. Дію не додано.'
        : S.sent ? 'Пакет уже надіслано. Дію не додано.'
        : 'Поки ви вирішували, облік змінився. Дію не додано: перевірте й повторіть.', true);
      render();
      return false;
    }
    const r = addOp(S.cart, op, S.doc.c);
    if (!r.ok) {
      note('Кошик повний. Надішліть ці дії, решту після оновлення.', true);
    } else {
      S.cart = r.cart;
      if (draft) delete S.drafts[draft];
      note(done || 'Додано в пакет: ' + describeOp(op, S.doc));
    }
    render();
    return r.ok;
  }

  function drop(op) {
    const before = S.cart.length;
    S.cart = removeOp(S.cart, op);
    note('Прибрано з пакета: ' + describeOp(op, S.doc) +
      (before - S.cart.length > 1 ? '. Разом із номером прибрано й дію з адміністратором.' : ''));
    render();
  }

  async function send() {
    if (!S.cart.length || locked()) return;
    const packet = buildPacket(S.doc.c, S.cart);
    if (utf8Length(packet) > MAX_PACKET) { note('Пакет не влазить у 4096 байтів. Приберіть кілька дій.', true); render(); return; }
    // синхронно: вікно закриється відразу після sendData
    local.set('nl_panel_sent', JSON.stringify({ c: S.doc.c, at: now() }));
    S.sent = true;
    syncWindow();
    try {
      tg.sendData(packet);
      note('Надіслано. Картку з підтвердженням дивіться в чаті бота.');
    } catch (e) {
      S.sent = false;
      local.remove('nl_panel_sent');
      note('Не вдалося надіслати. Пакет лишився тут: закрийте панель і відкрийте її кнопкою «Панель» у чаті бота, або зробіть це кнопками в чаті.', true);
    }
    render();
  }

  // ---- прості екрани ----

  function screen(title, lines, buttons) {
    app.replaceChildren(h('main', { class: 'screen' },
      mark(), h('h1', { tabindex: '-1' }, title),
      lines.map(t => h('p', null, t)),
      buttons && buttons.length ? h('div', { class: 'buttons' }, buttons) : null));
    say(title + '. ' + lines.join(' '));
    syncWindow();
    started();
  }

  function started() {
    const f = document.getElementById('fallback');
    if (f) f.remove();
  }

  function lockScreen(error) {
    S.atLock = true;
    const input = h('input', { type: 'password', id: 'pw', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
    const problem = h('p', { class: 'error', role: 'alert' }, error || '');
    const form = h('form', {
      onsubmit: e => {
        e.preventDefault();
        const pw = input.value.trim();
        if (!PW_RE.test(pw)) {
          problem.textContent = 'Це не схоже на пароль панелі: щонайменше 32 знаки без пробілів. Скопіюйте повідомлення бота повністю.';
          return;
        }
        unlock(pw, false);
      },
    },
      h('label', { for: 'pw' }, 'Пароль панелі'), input, problem,
      h('button', { type: 'submit', class: 'primary' }, 'Відкрити'));
    app.replaceChildren(h('main', { class: 'screen' },
      mark(), h('h1', null, 'Панель ліцензій'),
      h('p', null, 'Вставте пароль панелі. Бот покаже його за кнопкою «Пароль панелі».'),
      canSend ? null : h('p', { class: 'muted' }, VIEW_ONLY),
      form));
    started();
    input.focus();
  }

  const otherPassword = () => button('Ввести інший пароль', () => lockScreen());

  function failure(code) {
    if (code === 'auth') {
      screen('Пароль не той або дані пошкоджені.', ['Візьміть свіжий пароль у бота кнопкою «Пароль панелі». Якщо пароль правильний, закрийте панель, напишіть боту /panel і відкрийте ще раз.'], [otherPassword()]);
    } else if (code === 'format') {
      screen('Дані панелі пошкоджені або обрізані.', ['Найімовірніше, Telegram обрізав адресу. Напишіть боту /panel і відкрийте панель новою кнопкою.']);
    } else if (code === 'version') {
      screen('Бот і панель різних версій.', ['Оновіть бота або сторінку панелі. Кнопки в чаті працюють.']);
    } else {
      screen('Не вдалося показати панель.', ['Закрийте вікно й відкрийте ще раз. Кнопки в чаті працюють.']);
    }
  }

  // ---- отримання знімка ----

  async function readContainer(bytes, password) {
    const box = await openContainer(bytes, password);
    return decodeSnapshot(box.data, box.flags);
  }

  // Повертає true, якщо з пакета щось прибрано (повідомлення про це вже показано).
  function takeSnapshot(doc) {
    // старого знімка може не бути (новий пароль), а пакет лишився: звіряємо завжди
    const old = S.doc || doc;
    let removed = false;
    if (S.cart.length) {
      const r = rebaseCart(S.cart, doc);
      S.cart = r.cart;
      removed = r.dropped.length > 0;
      if (removed) {
        // попереднє таке повідомлення ще на екрані: його дії лишаються в переліку
        const lost = [...((S.notice && S.notice.lost) || []), ...r.dropped.map(op => describeOp(op, old))];
        note((doc.fz ? 'Зміни заморожено. Ці дії прибрано з пакета: ' : 'Ці дії прибрано, бо ліцензію змінили: ') +
          lost.join('; ') + '.', true, lost);
      }
    }
    S.doc = doc;
    if (S.view.name === 'card' && !doc.u.some(u => u.n === S.view.n)) { S.view = { name: 'list' }; S.drafts = {}; }
    return removed;
  }

  // Усе, від чого залежить вигляд: без змін фонове оновлення не перемальовує й не чіпає поля.
  const pageState = () => JSON.stringify(S.doc && [S.doc, S.shelfError, now() - S.doc.t > 90000, today()]);

  function readCache() {
    const c = quiet(() => JSON.parse(local.get('nl_panel_last')));
    return c && typeof c.b === 'string' && typeof c.at === 'number' ? c : null;
  }

  async function fetchShelf() {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 20000);
    try {
      const res = await fetch(shelfUrl(S.params.d), {
        headers: { Accept: 'application/vnd.github.raw+json' }, cache: 'no-store', credentials: 'omit', signal: abort.signal,
      });
      if (res.status === 200) return { bytes: new Uint8Array(await res.arrayBuffer()) };
      if (res.status === 403 || res.status === 429) {
        const reset = Number(res.headers.get('x-ratelimit-reset'));
        S.blockAuto = true;
        return { error: 'GitHub обмежив запити (60 на годину з однієї адреси).' + (reset ? ' Спробуйте після ' + humanTime(reset) + '.' : ' Спробуйте пізніше.') };
      }
      if (res.status === 404) return { error: 'Знімка ще немає. Зачекайте хвилину або напишіть боту /panel.' };
      return { error: 'Не вдалося отримати знімок.' };
    } catch (e) {
      return { error: 'Не вдалося отримати знімок. Перевірте інтернет.' };
    } finally {
      clearTimeout(timer);
    }
  }

  async function refresh(manual) {
    const t = now();
    if (S.busy) return;
    if (manual && t - S.lastTry < 10) { refreshNote('Оновлювати можна не частіше разу на 10 секунд.'); if (S.doc) render(); return; }
    if (!manual && (S.blockAuto || t - S.shelfAt < 60 || t - S.lastTry < 60)) return;
    const before = pageState();
    S.busy = true;
    S.lastTry = t;
    const r = await fetchShelf();
    S.busy = false;
    if (!S.password) return;
    if (r.error) {
      S.shelfError = r.error;
    } else {
      S.lastBytes = r.bytes;
      try {
        const doc = await readContainer(r.bytes, S.password);
        S.shelfError = null;
        S.shelfAt = now();
        let removed = false;
        if (!S.doc || doc.t >= S.doc.t) {
          removed = takeSnapshot(doc);
          local.set('nl_panel_last', JSON.stringify({ at: S.shelfAt, b: b64urlEncode(r.bytes) }));
        }
        if (manual && !removed) refreshNote('Знімок оновлено.');
      } catch (e) {
        S.shelfError = e.message === 'auth' ? 'Пароль не той або дані пошкоджені.'
          : e.message === 'version' ? 'Бот і панель різних версій.' : 'Дані панелі пошкоджені або обрізані.';
      }
    }
    if (S.shelfError) say(S.shelfError);
    if (manual || pageState() !== before) render();
  }

  async function unlock(password, stored) {
    S.password = password;
    S.atLock = false;
    S.notice = null;
    screen('Відкриваю панель', ['Розшифровую облік.']);
    try {
      if (S.params.s) {
        takeSnapshot(await readContainer(b64urlDecode(S.params.s), password));
      } else {
        S.doc = null;
        const cache = readCache();
        // спершу те, що вже є на пристрої: щойно отримане, потім збережене
        const known = [S.lastBytes && { bytes: () => S.lastBytes, at: S.lastTry }, cache && { bytes: () => b64urlDecode(cache.b), at: cache.at }];
        for (const c of known.filter(Boolean)) {
          try {
            takeSnapshot(await readContainer(c.bytes(), password));
            S.shelfAt = c.at;
            break;
          } catch (e) { /* знімок від старого пароля: візьмемо свіжий */ }
        }
        if (!S.doc) {
          await refresh(true);
          if (!S.doc) {
            if (S.shelfError && S.shelfError.startsWith('Пароль')) { failure('auth'); return; }
            screen(S.shelfError || 'Не вдалося отримати знімок.', [S.notice ? S.notice.text : 'Кнопки в чаті працюють.'],
              [button('Спробувати ще', () => unlock(password, stored)), otherPassword()]);
            return;
          }
          // «Знімок оновлено» тут зайве, а про прибрані дії сказати треба
          if (S.notice && !S.notice.bad) S.notice = null;
        }
      }
    } catch (e) {
      failure(e.message);
      return;
    }
    if (!stored) await savePassword(password);
    S.view = { name: 'list' };
    S.drafts = {};
    render(true);
    if (S.params.d) refresh(false);
  }

  // ---- спільні частини сторінки ----

  const pad = n => String(n).padStart(2, '0');

  function humanTime(sec) {
    if (!sec) return 'час невідомий';
    const d = new Date(sec * 1000);
    return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  const banner = (text, kind, ...extra) => h('div', { class: 'banner ' + (kind || 'warn') }, icon('warn'), h('p', null, text), extra);

  const CUT_TEXT = [
    'з журналу лишилося 20 записів', 'журналу немає', null, // рівень 3 нічого не прибирає
    'немає звільнених місць для повернення, запитів лише 10 останніх', 'у місцях немає телефонів та імен',
    'немає списку місць, тож звільнити місце звідси не можна',
  ];

  function banners() {
    const d = S.doc, out = [];
    if (!canSend) out.push(banner(VIEW_ONLY));
    if (d.fz) out.push(banner('Зміни заморожено. Зняти можна лише на роутері: unfreeze = ' + d.fz.no + '.', 'bad'));
    if (now() - d.t > 90000) out.push(banner('Знімку понад добу: можливо, бот не працює. Перевірте бота в чаті.'));
    if (S.shelfError) out.push(banner(S.shelfError + ' Показано збережений знімок.', 'warn',
      button('Спробувати ще', () => refresh(true)), S.shelfError.startsWith('Пароль') ? otherPassword() : null));
    if (d.cut > 0) out.push(banner('Знімок скорочений: ' + CUT_TEXT.slice(d.cut >= 2 ? 1 : 0, d.cut).filter(Boolean).join('; ') + '.'));
    const sent = quiet(() => JSON.parse(local.get('nl_panel_sent')));
    if (!S.sentClosed && sent && sent.c === d.c && now() - sent.at < 900)
      out.push(banner('З цього знімка вже надсилали дії. Якщо ви їх підтвердили, дочекайтесь оновлення; відповідь дивіться в чаті.', 'warn',
        button('Зрозуміло', () => { S.sentClosed = true; render(); })));
    return out;
  }

  const TABS = [['list', 'Ліцензії'], ['requests', 'Запити'], ['log', 'Журнал'], ['more', 'Ще']];

  function go(view) {
    const from = S.view;
    if (from.name === 'list') S.listScroll = quiet(() => window.scrollY) || 0;
    const back = view.name === 'list' && from.name === 'card';
    S.view = view;
    S.notice = null;
    S.drafts = {};
    // з картки назад: туди ж, звідки відкрили
    if (back) render(false, 'row-' + from.n);
    else render(true);
    quiet(() => window.scrollTo(0, back ? S.listScroll : 0));
  }

  function render(toTop, focusKey) {
    if (!S.doc || S.atLock) return;
    const active = document.activeElement;
    const key = focusKey || (!toTop && active && active.getAttribute ? active.getAttribute('data-focus') : null);
    const views = { list: listView, card: cardView, new: newView, requests: requestsView, log: logView, cart: cartView, more: moreView };
    const header = h('header', null,
      h('div', { class: 'top' },
        h('p', { class: 'brand' }, mark(), S.doc.bn || 'NetLens'),
        h('p', { class: 'muted' }, 'Станом на ' + humanTime(S.doc.t)),
        S.params.d ? button([icon('refresh'), 'Оновити'], () => refresh(true), { 'data-focus': 'refresh' }) : null),
      h('nav', { 'aria-label': 'Розділи' }, TABS.map(([name, label]) => {
        const count = name === 'requests' ? S.doc.rq.length : 0;
        return button([icon(name), h('span', null, label)], () => go({ name }), {
          'data-focus': 'tab-' + name, 'aria-current': S.view.name === name || (name === 'list' && (S.view.name === 'card' || S.view.name === 'new')) ? 'page' : null,
          'data-count': count || null, 'aria-label': count ? label + ': ' + count : null,
        });
      })));
    const main = h('main', { class: 'view-' + S.view.name }, banners(), views[S.view.name]());
    app.replaceChildren(header, main, footer());
    syncWindow();
    started();
    const target = key && findFocus(key);
    if (target && !target.disabled) target.focus();
    else if (toTop || key) { const title = main.querySelector('h1'); if (title) title.focus(); }
  }

  const findFocus = key => Array.from(app.querySelectorAll('[data-focus]')).find(el => el.getAttribute('data-focus') === key);

  function footer() {
    const notice = S.notice ? h('p', { class: 'notice' + (S.notice.bad ? ' bad' : '') }, S.notice.text) : null;
    if (!canSend) return h('footer', null, notice);
    const bytes = utf8Length(buildPacket(S.doc.c, S.cart));
    const text = S.sent ? 'Пакет надіслано' : S.cart.length
      ? 'Не надіслано: дій ' + S.cart.length + ' · ' + bytes + ' з ' + MAX_PACKET + ' байтів'
      : 'Ненадісланих змін немає';
    return h('footer', null, notice,
      h('div', { class: 'cartbar' + (S.cart.length && !S.sent ? ' dirty' : '') },
        h('p', null, text),
        S.view.name === 'cart' ? null : button([icon('box'), 'Пакет'], () => go({ name: 'cart' }), { 'data-focus': 'cart', class: S.cart.length ? 'primary' : null })));
  }

  const title = text => h('h1', { tabindex: '-1' }, text);
  const badge = state => h('span', { class: 'badge ' + state }, STATE_TEXT[state]);
  const empty = (text, ...extra) => h('div', { class: 'empty' }, icon('box'), h('p', null, text), extra);

  function pendingList(ops) {
    if (!ops.length) return null;
    return h('section', { class: 'pending' }, h('h2', null, 'У пакеті, ще не надіслано'),
      h('ul', null, ops.map(op => h('li', null, h('span', null, describeOp(op, S.doc)),
        button('Прибрати', () => drop(op), { 'data-focus': 'drop-' + opKey(op), 'aria-label': 'Прибрати: ' + describeOp(op, S.doc) })))));
  }

  // ---- список ----

  function listView() {
    const day = today();
    const results = h('div', null);
    // сам вузол не міняється, інакше читач екрана не помітить нового тексту
    const count = h('p', { class: 'muted count', role: 'status' });
    const fill = () => {
      const found = filterLicences(S.doc.u, S.query, S.filter, day);
      const rows = found.map(u => {
        const plan = seatPlan(u, []), state = licenceState(u, day);
        const queued = S.cart.filter(op => op[1] === u.n && op[0] !== 'new').length;
        return h('li', null, button([
          h('span', { class: 'num' }, '№' + u.n),
          h('span', { class: 'name' }, u.nm || 'без назви',
            u.dm ? h('span', { class: 'badge revoked' }, 'файл пошкоджений') : null,
            queued ? h('span', { class: 'badge incart' }, 'у пакеті: ' + queued) : null),
          h('span', { class: 'seats' }, h('span', { class: 'label' }, 'місць '), plan.used + '/' + u.s),
          h('span', { class: 'until' }, h('span', { class: 'label' }, 'до '), humanDate(u.to)),
          h('span', { class: 'state' }, badge(state)),
        ], () => go({ name: 'card', n: u.n }), { class: 'row', 'data-focus': 'row-' + u.n }));
      });
      const bad = S.doc.bad.map(n => h('li', { class: 'broken' }, '№' + n + ': файл ліцензії пошкоджений, запасної копії немає. Відновіть облік із копії.'));
      let body = null;
      if (!S.doc.u.length) {
        if (!bad.length) body = empty(locked() ? 'Ліцензій ще немає.' : 'Ліцензій ще немає. Створіть першу кнопкою «Нова ліцензія».');
      } else if (!found.length) body = empty('Нічого не знайдено. Змініть пошук або фільтр.',
        button('Показати всі', () => { S.query = ''; S.filter = 'all'; render(); }));
      else body = h('div', { class: 'colhead', 'aria-hidden': 'true' }, ['№', 'Назва', 'Місця', 'Строк', 'Стан'].map(t => h('span', null, t)));
      count.textContent = 'Показано ' + found.length + ' з ' + S.doc.u.length;
      results.replaceChildren(...[body, h('ul', { class: 'rows' }, rows, bad)].filter(Boolean));
    };
    const search = h('input', {
      type: 'search', value: S.query, 'data-focus': 'search', autocomplete: 'off',
      oninput: e => { S.query = e.target.value; fill(); },
    });
    const select = h('select', { 'data-focus': 'filter', onchange: e => { S.filter = e.target.value; fill(); } },
      [['all', 'Усі'], ['active', 'Чинні'], ['expiring', 'Скоро закінчуються'], ['expired', 'Прострочені'], ['revoked', 'Відкликані']]
        .map(([v, t]) => h('option', { value: v }, t)));
    select.value = S.filter;
    fill();
    return [
      title('Ліцензії'),
      h('div', { class: 'filters' },
        h('label', { class: 'grow' }, 'Пошук: номер, назва, телефон, ПК', search),
        h('label', null, 'Стан', select),
        canSend ? button([icon('plus'), 'Нова ліцензія'], () => go({ name: 'new' }), { class: 'primary', disabled: locked(), 'data-focus': 'new' }) : null),
      count,
      results,
    ];
  }

  // ---- картка ----

  // Набране, але ще не додане в пакет, переживає перемальовку. Повертає функцію «запамʼятати».
  function keep(key, input) {
    if (Object.hasOwn(S.drafts, key)) input.value = S.drafts[key];
    const save = () => { S.drafts[key] = input.value; };
    input.addEventListener('input', save);
    input.addEventListener('change', save);
    return save;
  }

  // Поле з кнопкою «У пакет»: submit отримує значення й повертає дію або текст помилки.
  function field(key, label, input, submit, hint) {
    const error = h('p', { class: 'error', role: 'alert' });
    input.setAttribute('data-focus', key);
    keep(key, input);
    return h('form', {
      class: 'field', novalidate: true,
      onsubmit: e => {
        e.preventDefault();
        const r = submit(input.value.trim());
        if (typeof r === 'string') { error.textContent = r; input.setAttribute('aria-invalid', 'true'); return; }
        add(r, undefined, key);
      },
    },
      h('label', null, label, input),
      h('button', { type: 'submit', disabled: input.disabled, 'data-focus': key + '-add', 'aria-label': 'У пакет: ' + label }, 'У пакет'),
      hint ? h('p', { class: 'muted hint' }, hint) : null, error);
  }

  const whole = (s, min, max) => (/^\d{1,5}$/.test(s) && Number(s) >= min && Number(s) <= max ? Number(s) : null);

  function cardView() {
    const u = S.doc.u.find(x => x.n === S.view.n);
    const day = today(), lim = S.doc.lim, state = licenceState(u, day), plan = seatPlan(u, S.cart);
    const mine = S.cart.filter(op => op[1] === u.n && op[0] !== 'new');
    const base = code => [code, u.n, u.v, u.h];
    const off = locked() || !!u.dm;
    const nameOp = pending(op => op[0] === 'name' && op[1] === u.n);
    const dateOp = pending(op => op[0] === 'date' && op[1] === u.n);
    const queued = (code, arg) => pending(op => op[0] === code && op[1] === u.n && (arg === undefined || op[4] === arg));
    const act = (code, label, op, key, extra) => {
      const have = queued(code, op[4]);
      if (have) return button('Прибрати з пакета', () => drop(have), { 'data-focus': key, disabled: off, 'aria-label': 'Прибрати з пакета: ' + describeOp(have, S.doc) });
      return button(label, extra.run || (() => add(op)), { 'data-focus': key, disabled: off || extra.disabled, class: extra.class, 'aria-label': extra.aria });
    };

    const facts = h('dl', null,
      [['Номери', u.ph.map(p => p + (isAdmin(u, p) ? ' (адміністратор)' : '')).join(', ') || 'немає'],
        ['Місця', 'зайнято ' + plan.used + ' з ' + u.s],
        ['Строк', 'до ' + humanDate(u.to)],
        u.rv !== undefined ? ['Відкликана', humanTime(u.rv)] : null,
        u.rf ? ['Відмов в активації', u.rf] : null]
        .filter(Boolean).map(([k, v]) => h('div', null, h('dt', null, k), h('dd', null, v))));

    const head = [
      button([icon('back'), 'До списку'], () => go({ name: 'list' }), { 'data-focus': 'back' }),
      h('h1', { tabindex: '-1' }, licenceTitle(u, u.n)), h('p', null, badge(state)), facts, pendingList(mine),
    ];
    // пошкоджена й відкликана: місця лише для перегляду
    if (u.dm) return [head, banner('Файл ліцензії пошкоджений: показано запасну копію, дії заборонені. Відновіть облік із копії.', 'bad'),
      placesSection(u, plan, null), freedSection(u, plan, null)];

    const rowAct = state === 'revoked' ? null : act;
    const places = [placesSection(u, plan, rowAct), freedSection(u, plan, rowAct)];
    const del = () => ask({ title: 'Видалити ліцензію №' + u.n + '?', text: 'Порожню ліцензію буде видалено назавжди, коли ви підтвердите пакет у чаті.', ok: 'Покласти в пакет', danger: true })
      .then(yes => { if (yes) add(base('del')); });

    if (state === 'revoked') {
      return [head, canSend ? h('section', null, h('h2', null, 'Дії з відкликаною'),
        h('div', { class: 'buttons' },
          u.rr ? act('restore', 'Повернути ліцензію', base('restore'), 'restore', {}) : null,
          u.dl ? act('del', 'Видалити', base('del'), 'del', { run: del, class: 'danger' }) : null),
        !u.rr && !u.dl ? h('p', { class: 'muted' }, 'Повернути вже не можна (минуло 7 днів), а видалити можна лише порожню.') : null) : null, places];
    }

    const forms = [];
    if (canSend) {
      const dis = attrs => ({ ...attrs, disabled: off });
      forms.push(h('section', null, h('h2', null, 'Змінити'),
        field('name', 'Назва', h('input', dis({ type: 'text', value: nameOp ? nameOp[4] : u.nm || '', maxlength: '48' })), v => {
          if (v === (u.nm || '') && !nameOp) return 'Назва та сама.';
          return nameError(v) || [...base('name'), v];
        }),
        field('seats', 'Місць', h('input', dis({ type: 'number', inputmode: 'numeric', value: String(plan.seats), min: String(plan.minSeats), max: String(lim.ms) })), v => {
          const k = whole(v, plan.minSeats, lim.ms);
          if (k === null) return 'Напишіть число від ' + plan.minSeats + ' до ' + lim.ms + '. Щоб зробити менше, спершу звільніть місця.';
          return k === u.s && !queued('seats') ? 'Стільки місць і є.' : [...base('seats'), k];
        }),
        field('date', 'Строк до', h('input', dis({ type: 'date', value: dateOp ? dateOp[4] : u.to, min: addDays(day, 1), max: addDays(day, lim.md) })), v => {
          if (!isDate(v) || v <= day || v > addDays(day, lim.md))
            return 'Дата має бути пізніше за сьогодні й не далі ніж ' + humanDate(addDays(day, lim.md)) + '.';
          return v === u.to && !dateOp && !queued('ext') ? 'Строк той самий.' : [...base('date'), v];
        })));

      forms.push(h('section', null, h('h2', null, 'Продовжити'),
        h('div', { class: 'buttons' }, lim.tm.map(days => {
          const p = extendPreview(u, days, day, lim.md);
          return act('ext', '+' + days + ' дн. → ' + (p.ok ? humanDate(p.to) : 'далі не можна'), [...base('ext'), days], 'ext-' + days, { disabled: !p.ok });
        })),
        h('p', { class: 'muted' }, 'Не далі ніж ' + humanDate(addDays(day, lim.md)) + '. Новий строк замінює попередню зміну строку в пакеті.')));
    }

    // кнопка «зробити / зняти адміністратора» біля номера
    const admin = p => {
      const on = !isAdmin(u, p), op = [...base(on ? 'adm+' : 'adm-'), p];
      const label = on ? 'Зробити адміністратором' : 'Зняти адміністратора';
      const run = () => ask({
        title: on ? 'Зробити ' + p + ' адміністратором?' : 'Зняти адміністратора з ' + p + '?',
        text: on ? 'Ця людина бачитиме комп’ютери цієї ліцензії й зможе звільняти в ній місця.' : 'Ця людина більше не бачитиме комп’ютерів ліцензії й не зможе звільняти місця. Номер лишиться в ліцензії, активовані комп’ютери працюватимуть далі.',
        ok: 'Покласти в пакет', danger: true,
      }).then(yes => { if (yes) add(op); });
      return act(op[0], label, op, 'admin-' + p, { run, aria: label + ': ' + p });
    };
    const removal = p => {
      const lost = S.cart.some(op => op[0].startsWith('adm') && op[1] === u.n && op[4] === p);
      const text = [u.ph.length === 1 ? 'Це останній номер: нові ПК активувати буде нікому.' : null,
        lost ? 'Дію з адміністратором для цього номера прибрано.' : null].filter(Boolean).join(' ');
      add([...base('ph-'), p], text ? 'Додано в пакет. ' + text : null);
    };
    const added = S.cart.filter(op => op[0] === 'ph+' && op[1] === u.n).map(op => op[4]);
    const numbers = [
      ...u.ph.map(p => h('li', null,
        h('span', null, p, isAdmin(u, p) ? [' ', h('span', { class: 'badge ok' }, 'Адміністратор')] : null),
        canSend ? h('div', { class: 'buttons' },
          // номеру, який знімають, адміністратора не призначають
          queued('ph-', p) ? null : admin(p),
          act('ph-', 'Зняти номер', [...base('ph-'), p], 'ph-' + p, { aria: 'Зняти номер ' + p, run: () => removal(p) })) : null)),
      // щойно доданий у пакет номер теж можна зробити адміністратором
      ...added.map(p => h('li', null,
        h('span', null, p, ' ', h('span', { class: 'badge incart' }, 'у пакеті')),
        canSend ? h('div', { class: 'buttons' }, admin(p)) : null)),
    ];

    forms.push(h('section', null, h('h2', null, 'Номери'),
      numbers.length ? h('ul', { class: 'items' }, numbers) : h('p', { class: 'muted' }, 'Номерів немає.'),
      canSend ? field('phone', 'Додати номер', h('input', { type: 'tel', placeholder: '+380000000000', disabled: off }), v => {
        const p = normalizePhone(v);
        if (!p) return 'Не схоже на номер телефону. Приклад: +380000000000.';
        return u.ph.includes(p) ? 'Цей номер у ліцензії вже є.' : [...base('ph+'), p];
      }) : null));

    const revoke = () => ask({
      title: 'Відкликати ' + licenceTitle(u, u.n) + '?',
      text: ['Панель лише покладе відкликання в пакет. Після «Надіслати» бот покаже картку й попросить набрати ВІДКЛИКАТИ ще раз, уже в чаті. Без цього нічого не станеться.',
        (u.pl || []).some(p => p.m === 'o') ? 'Увага: комп’ютери з кодом без інтернету працюватимуть до кінця дії коду.' : null],
      ok: 'Покласти в пакет', danger: true, word: 'ВІДКЛИКАТИ',
    }).then(yes => { if (yes) add(base('revoke')); });

    const danger = canSend ? h('section', { class: 'dangerzone' }, h('h2', null, 'Небезпечні дії'),
      h('div', { class: 'buttons' },
        act('revoke', 'Відкликати ліцензію', base('revoke'), 'revoke', { run: revoke, class: 'danger' }),
        u.dl && plan.used === 0 ? act('del', 'Видалити порожню', base('del'), 'del', { run: del, class: 'danger' }) : null),
      h('p', { class: 'muted' }, 'Відкликання треба підтвердити двічі: тут і словом у чаті бота.')) : null;

    return [head, forms, places, danger];
  }

  // act = null: лише перегляд, без кнопок.
  function placesSection(u, plan, act) {
    if (!u.pl) return h('section', null, h('h2', null, 'Місця'),
      h('p', { class: 'muted' }, 'Знімок скорочений: списку місць немає (зайнято ' + plan.used + ').' + (act ? ' Звільнити місце можна кнопками в чаті.' : '')));
    const rows = u.pl.map(p => {
      const bits = [
        (p.k | 0) & 2 ? 'віртуальна машина' : 'комп’ютер',
        p.m === 'o' ? 'без інтернету' + (p.od ? ', код до ' + humanDate(p.od) : '') : p.m === 'g' ? 'вручну' : null,
        p.d ? humanTime(p.d) : 'дата невідома', p.p || null, p.w || null,
      ].filter(Boolean).join(' · ');
      const op = ['rel', u.n, u.v, u.h, p.n];
      const release = () => ask({
        title: 'Звільнити місце ' + p.n + (p.l ? ' «' + p.l + '»' : '') + '?',
        text: ['Місце звільниться, коли ви підтвердите пакет у чаті. Повернути його можна 7 днів.',
          p.m === 'o' ? 'Увага: код без інтернету працюватиме' + (p.od ? ' до ' + humanDate(p.od) : ' і далі') + '.' : null],
        ok: 'Покласти в пакет', danger: true,
      }).then(yes => { if (yes) add(op); });
      return h('li', null, h('span', null, h('strong', null, p.n + '. ' + (p.l || 'без назви')), h('span', { class: 'muted' }, bits)),
        canSend && act ? act('rel', 'Звільнити', op, 'rel-' + p.n, { run: release, class: 'danger', aria: 'Звільнити місце ' + p.n + (p.l ? ' «' + p.l + '»' : '') }) : null);
    });
    return h('section', null, h('h2', null, 'Місця'),
      rows.length ? h('ul', { class: 'items' }, rows) : h('p', { class: 'muted' }, 'Жодне місце не зайняте.'));
  }

  function freedSection(u, plan, act) {
    if (!u.fr.length || u.rv !== undefined) return null;
    return h('section', null, h('h2', null, 'Звільнені'),
      h('ul', { class: 'items' }, u.fr.map(([n, label, phone, at, k]) => h('li', null,
        h('span', null, h('strong', null, n + '. ' + (label || 'без назви')), h('span', { class: 'muted' }, [(k | 0) & 2 ? 'віртуальна машина' : null, at ? humanTime(at) : 'дата невідома', phone].filter(Boolean).join(' · '))),
        canSend && act ? act('back', 'Повернути', ['back', u.n, u.v, u.h, n], 'back-' + n, { disabled: plan.freeForBack <= 0, aria: 'Повернути місце ' + n + (label ? ' «' + label + '»' : '') }) : null))),
      act && plan.freeForBack <= 0 ? h('p', { class: 'muted' }, 'Вільних місць немає: щоб повернути, додайте місць або звільніть інше.') : null);
  }

  // ---- нова ліцензія ----

  function newView() {
    const day = today(), lim = S.doc.lim;
    const phone = h('input', { type: 'tel', placeholder: '+380000000000', 'data-focus': 'new-phone' });
    const seats = h('input', { type: 'number', inputmode: 'numeric', min: '1', max: String(lim.ms), value: '1' });
    const until = h('input', { type: 'date', min: addDays(day, 1), max: addDays(day, lim.md), value: addDays(day, lim.tm[0] || 30) });
    const name = h('input', { type: 'text', maxlength: '48' });
    const error = h('p', { class: 'error', role: 'alert' });
    keep('new-phone', phone);
    keep('new-seats', seats);
    const saveUntil = keep('new-until', until);
    keep('new-name', name);
    const form = h('form', {
      class: 'stack', novalidate: true,
      onsubmit: e => {
        e.preventDefault();
        const p = normalizePhone(phone.value), k = whole(seats.value.trim(), 1, lim.ms), d = until.value, nm = name.value.trim();
        const holder = p && phoneHolder(S.doc, S.cart, p);
        const twice = p && pending(op => op[0] === 'new' && op[1] === p);
        const problem = !p ? 'Не схоже на номер телефону. Приклад: +380000000000.'
          : k === null ? 'Напишіть кількість місць від 1 до ' + lim.ms + '.'
          : !isDate(d) || d <= day || d > addDays(day, lim.md) ? 'Дата має бути пізніше за сьогодні й не далі ніж ' + humanDate(addDays(day, lim.md)) + '.'
          : nameError(nm) ? nameError(nm)
          : holder ? 'Для цього номера вже є ' + licenceTitle(holder, holder.n) + '. Бот нову не створить: змініть ту.'
          : twice ? 'Для цього номера нова ліцензія вже в пакеті. Приберіть її й додайте знову.' : null;
        if (problem) { error.textContent = problem; return; }
        if (add(['new', p, k, d, nm], 'Нову ліцензію додано в пакет.')) go({ name: 'cart' });
      },
    },
      h('label', null, 'Телефон', phone),
      h('label', null, 'Місць', seats),
      h('label', null, 'Строк до', until),
      h('div', { class: 'buttons' }, lim.tm.map(n => button(n + ' дн.', () => {
        until.value = addDays(day, Math.min(n, lim.md));
        saveUntil();
        say('Строк до ' + humanDate(until.value));
      }))),
      h('label', null, 'Назва (можна порожню)', name),
      error,
      h('button', { type: 'submit', class: 'primary', disabled: locked() }, 'Покласти в пакет'));
    return [
      button([icon('back'), 'До списку'], () => go({ name: 'list' }), { 'data-focus': 'back' }),
      title('Нова ліцензія'),
      h('p', { class: 'muted' }, 'Перший номер буде адміністратором ліцензії. Інші дії з новою ліцензією можна зробити після оновлення панелі: номера в неї ще немає.'),
      form,
    ];
  }

  // ---- запити, журнал ----

  function requestsView() {
    return [title('Запити'), h('p', { class: 'muted' }, 'Тут лише перегляд. Вирішуються кнопками в чаті.'),
      S.doc.rq.length ? h('ul', { class: 'items' }, S.doc.rq.map(r => h('li', null, h('span', null,
        h('strong', null, KIND_TEXT[r.k] || r.k),
        h('span', { class: 'muted' }, [r.nm, r.p, r.n ? 'ліцензія №' + r.n : null, r.s ? 'місце ' + r.s : null, r.t ? humanTime(r.t) : null].filter(Boolean).join(' · '))))))
        : empty('Запитів немає.')];
  }

  function logView() {
    return [title('Журнал'),
      S.doc.lg.length ? h('ul', { class: 'items' }, S.doc.lg.map(([t, who, n, text]) => h('li', null, h('span', null,
        h('strong', null, (n ? '№' + n + ': ' : '') + text), h('span', { class: 'muted' }, humanTime(t) + ' · ' + who)))))
        : empty(S.doc.cut >= 2 ? 'Журнал не вмістився в знімок. Подивіться його кнопками в чаті.' : 'Журнал порожній.')];
  }

  // ---- пакет і меню ----

  function cartView() {
    if (!canSend) return [title('Пакет'), empty(VIEW_ONLY)];
    const packet = buildPacket(S.doc.c, S.cart), ops = JSON.parse(packet).ops;
    const warnings = cartWarnings(S.cart, S.doc), notes = cartNotes(S.cart, S.doc);
    const clear = () => ask({ title: 'Очистити пакет?', text: 'Усі ненадіслані дії зникнуть.', ok: 'Очистити', danger: true })
      .then(yes => { if (yes) { S.cart = []; note('Пакет очищено.'); render(); } });
    if (!ops.length) return [title('Пакет'), empty('Пакет порожній. Відкрийте ліцензію й виберіть дію: вона з’явиться тут, а бот нічого не змінить, доки ви не надішлете й не підтвердите.')];
    return [title('Пакет'),
      h('p', null, 'Дій ' + ops.length + ' з ' + MAX_OPS + ', ' + utf8Length(packet) + ' з ' + MAX_PACKET + ' байтів. Порядок виконання:'),
      h('ol', { class: 'items' }, ops.map(op => h('li', null, h('span', null, describeOp(op, S.doc)),
        button('Прибрати', () => drop(op), { 'data-focus': 'drop-' + opKey(op), disabled: S.sent, 'aria-label': 'Прибрати: ' + describeOp(op, S.doc) })))),
      warnings.length ? banner('Бот відмовить у частині дій. ' + warnings.join(' '), 'bad') : null,
      notes.length ? banner(notes.join(' ')) : null,
      ops.some(op => op[0] === 'revoke') ? banner('У пакеті є відкликання: у чаті бот попросить набрати слово ВІДКЛИКАТИ замість кнопки «Підтвердити».') : null,
      h('p', { class: 'muted' }, 'Після надсилання панель закриється. Бот покаже в чаті перелік дій і чекатиме підтвердження. З одного відкриття можна надіслати лише один пакет.'),
      h('div', { class: 'buttons' },
        button('Надіслати боту', send, { class: 'primary', disabled: locked(), 'data-focus': 'send' }),
        button('Очистити пакет', clear, { disabled: S.sent, 'data-focus': 'clear' }))];
  }

  function moreView() {
    const freeze = () => ask({
      title: 'Заморозити всі зміни?',
      text: 'Розморозити з панелі не можна: лише рядком unfreeze на роутері.',
      ok: 'Покласти в пакет', danger: true,
    }).then(yes => { if (yes) add(['freeze']); });
    const forget = () => ask({
      title: 'Забути пароль на цьому пристрої?',
      text: ['Пароль і збережений знімок буде стерто. Щоб відкрити панель, знадобиться пароль із чату.', S.cart.length ? 'Ненадіслані дії зникнуть.' : null],
      ok: 'Забути', danger: true,
    }).then(async yes => {
      if (!yes) return;
      note('Стираю пароль.');
      render();
      if (!await forgetStored()) {
        note('Пароль не стерто зі сховища Telegram. Спробуйте ще раз.', true);
        render();
        return;
      }
      S.drafts = {};
      S.password = null; S.doc = null; S.cart = []; S.notice = null; S.lastBytes = null; S.shelfError = null;
      syncWindow();
      lockScreen();
      say('Пароль стерто.');
    });
    const have = pending(op => op[0] === 'freeze');
    const full = canFull() ? h('section', null, h('h2', null, 'Вигляд'),
      button('На весь екран', toggleFull, { class: 'switch', role: 'switch', 'aria-checked': tg.isFullscreen ? 'true' : 'false', 'data-focus': 'full' })) : null;
    return [title('Ще'),
      full,
      canSend ? h('section', { class: 'dangerzone' }, h('h2', null, 'Заморозка'),
        h('p', null, 'Заморозка зупиняє всі зміни ліцензій. Беріть, якщо хтось чужий дістався до чату чи панелі.'),
        have ? button('Прибрати з пакета', () => drop(have), { 'data-focus': 'freeze' })
          : button('Заморозити', freeze, { class: 'danger', disabled: locked(), 'data-focus': 'freeze' })) : null,
      h('section', null, h('h2', null, 'Цей пристрій'), button('Забути пароль на цьому пристрої', forget, { 'data-focus': 'forget' })),
      h('section', null, h('h2', null, 'Знімок'), h('p', { class: 'muted' }, 'Станом на ' + humanTime(S.doc.t) + ', зміна обліку №' + S.doc.c + (S.doc.cut ? ', скорочення ' + S.doc.cut : '') + '.'),
        S.params.d ? null : h('p', { class: 'muted' }, 'Щоб оновити, закрийте панель і відкрийте знову кнопкою «Панель». Якщо дані старі, напишіть боту /panel.'))];
  }

  // ---- запуск ----

  function savedParams() {
    return [
      quiet(() => window.Telegram.WebView.initParams),
      quiet(() => JSON.parse(sessionStorage.getItem('__telegram__initParams'))),
    ];
  }

  async function start() {
    if (tg) { quiet(() => tg.ready()); quiet(() => tg.expand()); }
    applyTheme();
    if (inTelegram && tg.onEvent) quiet(() => tg.onEvent('themeChanged', applyTheme));
    if (canFull() && tg.onEvent) {
      quiet(() => tg.onEvent('fullscreenChanged', fullChanged));
      quiet(() => tg.onEvent('fullscreenFailed', fullFailed));
    }
    restoreFull();
    if (window.matchMedia) quiet(() => matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyTheme));
    if (inTelegram && version('6.1') && tg.BackButton) quiet(() => tg.BackButton.onClick(() => go({ name: 'list' })));
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || e.defaultPrevented || !S.doc || S.view.name === 'list' || document.querySelector('dialog')) return;
      // з поля перший Escape лише виходить із поля, щоб не згубити набране
      if (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) e.target.blur();
      else go({ name: 'list' });
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && S.doc && S.params.d) refresh(false);
    });

    if (!window.crypto || !window.crypto.subtle || typeof DecompressionStream === 'undefined') {
      screen('Цей пристрій не підтримує панель.', ['Оновіть Telegram і систему. Кнопки в чаті працюють.']);
      return;
    }
    S.params = readParams(window.NL_BOOT || {}, savedParams(), window.PANEL_CONFIG || {});
    if (!S.params.s && !S.params.d) {
      screen('Відкрийте панель кнопкою «Панель» у чаті бота.', ['Без цього в сторінки немає даних обліку.']);
      return;
    }
    const password = await loadPassword();
    if (password) await unlock(password, true);
    else lockScreen();
  }

  start().catch(() => failure(''));
})();
