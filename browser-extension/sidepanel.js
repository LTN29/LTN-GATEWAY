// SIMI cho Chrome – khung chat bên cạnh: luôn biết tab đang xem, gọi AI qua SIMI Gateway, AI tự thao tác trên trang
// bằng công cụ trong tools.js (đọc, bấm, gõ, cuộn, mở / chuyển tab), gọi skill SIMI bằng "/".
/* global chrome, SimiTools */
(() => {
  const $ = (s) => document.querySelector(s);
  const MAX_STEPS = 40;
  const KNOWN_SKILLS = [
    ['simi-tim-kiem-web', 'Tìm trên web'], ['simi-doc-trang-web', 'Đọc trang web'], ['simi-trinh-duyet', 'Dùng trình duyệt'],
    ['simi-doc-pdf', 'Đọc PDF'], ['simi-tai-lieu', 'Soạn tài liệu'], ['simi-tao-anh', 'Tạo ảnh'],
  ];
  const S = {
    msgs: [], view: [], running: false, stopped: false, abort: null, viewTab: null, ctlTab: null,
    allowed: new Set(), denied: new Set(), autoAllow: true, atts: [], skills: KNOWN_SKILLS.map(([name, label]) => ({ name, label, description: '' })),
    skillCache: new Map(), model: '', pop: null,
  };

  // ---------- cấu hình: file simi-config.js do bộ cài SIMI ghi, hoặc nhập tay ở Cài đặt ----------
  async function cfg() {
    const st = (await chrome.storage.local.get('simiConfig')).simiConfig || {};
    const f = self.SIMI_CONFIG || {};
    let gateway = String(st.gateway || f.gateway || 'https://ai.simi.vn/v1').trim().replace(/\/+$/, '');
    if (!/\/v1$/.test(gateway)) gateway += '/v1';
    return { gateway, root: gateway.replace(/\/v1$/, ''), key: String(st.key || f.key || '').trim(), clientId: String(st.clientId || f.clientId || '').trim() };
  }
  async function api(path, init = {}) {
    const c = await cfg();
    if (!c.key) throw Object.assign(new Error('Chưa có key SIMI'), { code: 'nokey' });
    const headers = { ...(init.headers || {}), authorization: 'Bearer ' + c.key };
    if (c.clientId) headers['x-ltn-client-id'] = c.clientId;
    return fetch(c.gateway + path, { ...init, headers });
  }
  function status(kind, text, link) {
    const el = $('#status'); el.className = 'status ' + (kind || '');
    $('#statusText').replaceChildren(text, ...(link ? [' · ', Object.assign(document.createElement('a'), { href: '#', textContent: link.text, onclick: (e) => { e.preventDefault(); link.go(); } })] : []));
  }

  // ---------- model ----------
  async function loadModels() {
    try {
      const r = await api('/models');
      if (r.status === 401 || r.status === 403) throw new Error('Key SIMI không hợp lệ');
      if (!r.ok) throw new Error('Gateway trả lỗi ' + r.status);
      const ids = ((await r.json()).data || []).map((m) => m.id).filter(Boolean);
      const sel = $('#model'); sel.replaceChildren(...ids.map((id) => Object.assign(document.createElement('option'), { value: id, textContent: id })));
      const saved = (await chrome.storage.local.get('simiModel')).simiModel;
      S.model = ids.includes(saved) ? saved : ids[0] || '';
      sel.value = S.model;
      status('ok', 'SIMI dùng được trình duyệt này');
    } catch (e) {
      if (e.code === 'nokey') status('bad', 'Chưa có key SIMI', { text: 'Mở Cài đặt', go: () => chrome.runtime.openOptionsPage() });
      else status('bad', 'Không kết nối được SIMI Gateway: ' + e.message, { text: 'Thử lại', go: loadModels });
    }
  }
  $('#model').addEventListener('change', (e) => { S.model = e.target.value; chrome.storage.local.set({ simiModel: S.model }); });

  // ---------- skill ----------
  async function loadSkills() {
    try {
      const c = await cfg();
      const r = await fetch(c.root + '/install/skills/index.json', { cache: 'no-store' });
      if (!r.ok) return;
      const list = await r.json();
      if (Array.isArray(list) && list.length) S.skills = list.map((s) => ({ name: s.name, label: s.label || s.name, description: s.description || '' }));
    } catch { /* giữ danh sách sẵn có */ }
  }
  async function loadSkill(name) {
    if (!S.skills.some((s) => s.name === name)) return 'Không có skill "' + name + '". Skill có: ' + S.skills.map((s) => s.name).join(', ');
    if (S.skillCache.has(name)) return S.skillCache.get(name);
    const c = await cfg();
    const r = await fetch(c.root + '/install/skills/' + encodeURIComponent(name) + '/SKILL.md', { cache: 'no-store' });
    if (!r.ok) return 'Không tải được skill ' + name + ' (HTTP ' + r.status + ').';
    const text = 'Hướng dẫn skill ' + name + ' (làm theo; phần nói về công cụ của Codex thì dùng công cụ trình duyệt tương ứng ở đây):\n\n' + (await r.text()).slice(0, 30000);
    S.skillCache.set(name, text); return text;
  }

  // ---------- tab đang xem + quyền điều khiển ----------
  const canControl = (id) => id != null && !S.denied.has(id) && (S.autoAllow || S.allowed.has(id));
  async function refreshTab() {
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
    S.viewTab = t || null;
    const ok = t && SimiTools.okUrl(t.url);
    $('#tabIcon').src = (t && t.favIconUrl && /^https?:|^data:/.test(t.favIconUrl)) ? t.favIconUrl : '';
    $('#tabTitle').textContent = t ? (ok ? (t.title || t.url) : 'Trang nội bộ của Chrome – mở một trang web để SIMI giúp') : 'Chưa có trang';
    $('#tabTitle').title = t ? (t.title + '\n' + t.url) : '';
    const allow = $('#allow'); allow.classList.toggle('hidden', !ok);
    const on = ok && canControl(t.id);
    allow.classList.toggle('on', on);
    allow.textContent = on ? 'SIMI dùng được tab này' : 'Cho phép SIMI điều khiển tab này';
    allow.title = on ? 'Bấm để chỉ cho SIMI đọc, không bấm / gõ trên tab này' : 'Cho SIMI bấm, gõ, mở trang trên tab này khi anh ra lệnh';
  }
  $('#allow').addEventListener('click', () => {
    const id = S.viewTab && S.viewTab.id; if (id == null) return;
    if (canControl(id)) { S.denied.add(id); S.allowed.delete(id); } else { S.denied.delete(id); S.allowed.add(id); }
    refreshTab();
  });
  chrome.tabs.onActivated.addListener(refreshTab);
  chrome.tabs.onUpdated.addListener((id, info) => { if (S.viewTab && id === S.viewTab.id && (info.title || info.status || info.favIconUrl || info.url)) refreshTab(); });
  chrome.windows.onFocusChanged.addListener(refreshTab);

  // ---------- hiển thị ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function inline(s) {
    return esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
  }
  // markdown gọn: đoạn, tiêu đề, danh sách, bảng, khối code, trích dẫn
  function md(src) {
    const lines = String(src || '').replace(/\r/g, '').split('\n'); const out = []; let i = 0;
    while (i < lines.length) {
      const l = lines[i];
      if (/^```/.test(l)) { const buf = []; i++; while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]); i++; out.push('<pre><code>' + esc(buf.join('\n')) + '</code></pre>'); continue; }
      if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
        const row = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
        const head = row(l); i += 2; const body = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) body.push(row(lines[i++]));
        out.push('<div class="tw"><table><thead><tr>' + head.map((c) => '<th>' + inline(c) + '</th>').join('') + '</tr></thead><tbody>' + body.map((r) => '<tr>' + r.map((c) => '<td>' + inline(c) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>');
        continue;
      }
      const h = l.match(/^(#{1,4})\s+(.*)/); if (h) { out.push('<h3>' + inline(h[2]) + '</h3>'); i++; continue; }
      if (/^\s*([-*]|\d+[.)])\s+/.test(l)) {
        const ordered = /^\s*\d+[.)]/.test(l); const items = [];
        while (i < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*]|\d+[.)])\s+/, ''));
        out.push((ordered ? '<ol>' : '<ul>') + items.map((x) => '<li>' + inline(x) + '</li>').join('') + (ordered ? '</ol>' : '</ul>'));
        continue;
      }
      if (/^>\s?/.test(l)) { const buf = []; while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, '')); out.push('<blockquote>' + inline(buf.join(' ')) + '</blockquote>'); continue; }
      if (!l.trim()) { i++; continue; }
      const buf = []; while (i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|\s*([-*]|\d+[.)])\s|>|\s*\|)/.test(lines[i])) buf.push(lines[i++]);
      if (!buf.length) buf.push(lines[i++]);
      out.push('<p>' + buf.map(inline).join('<br>') + '</p>');
    }
    return out.join('');
  }
  const box = () => $('#msgs');
  // tự cuộn theo câu trả lời chỉ khi người dùng đang ở cuối; cuộn lên đọc tin cũ thì không bị kéo xuống, hiện nút ↓
  let stick = true;
  const toEnd = (force) => { const b = box(); if (force === true) stick = true; if (stick) b.scrollTop = b.scrollHeight; syncBottomBtn(); };
  function syncBottomBtn() {
    const b = box(); const btn = document.getElementById('toBottom'); if (!b || !btn) return;
    const away = b.scrollHeight - b.scrollTop - b.clientHeight > 120;
    btn.hidden = !away;
    if (away) btn.style.top = (b.getBoundingClientRect().bottom - 46) + 'px';
  }
  document.getElementById('msgs').addEventListener('scroll', () => { const b = box(); stick = b.scrollHeight - b.scrollTop - b.clientHeight < 60; syncBottomBtn(); }, { passive: true });
  document.getElementById('toBottom').addEventListener('click', () => { const b = box(); stick = true; b.scrollTo({ top: b.scrollHeight, behavior: 'smooth' }); });
  addEventListener('resize', syncBottomBtn);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  function hello() {
    const h = el('div', 'hello');
    const mark = el('span', 'logo bot mark'); mark.innerHTML = $('#botLogo').innerHTML; // robot SIMI (mắt chớp)
    h.append(mark, el('h2', null, 'Chào anh, em là SIMI'), el('p', null, 'Em thấy trang anh đang xem và làm giúp ngay trên đó: tìm sản phẩm, so sánh giá, tóm tắt, điền form, mở tab.'));
    const ideas = el('div', 'ideas');
    for (const t of ['Tóm tắt trang này giúp anh', 'Tìm sản phẩm này trên Shopee, lấy 5 shop giá tốt nhất', 'So sánh giá và đánh giá các sản phẩm trên trang này', 'Soạn tin nhắn hỏi shop về sản phẩm này']) {
      const b = el('button', 'chipbtn', t); b.onclick = () => send(t); ideas.append(b);
    }
    h.append(ideas); return h;
  }
  function renderUser(v) {
    const n = el('div', 'm me');
    if (v.skill) n.append(el('span', 'skill', '/' + v.skill + ' '));
    n.append(document.createTextNode(v.text || ''));
    for (const img of v.imgs || []) { const i = el('img'); i.src = img; n.append(i); }
    return n;
  }
  function botView(v) {
    const n = el('div', 'm bot'); const body = el('div', 'md'); const extra = el('div');
    // các bước đã làm: 1 dòng "Đã làm N bước" (đang làm thì hiện bước hiện tại), bấm để xem danh sách
    const steps = el('details', 'steps hidden'); const sum = el('summary'); const list = el('ol');
    steps.append(sum, list);
    const head = (live, text) => {
      const ic = live ? el('span', 'spin') : el('span', 'check');
      if (!live) ic.innerHTML = '<svg viewBox="0 0 24 24" style="width:14px;height:14px"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
      const chev = el('span', 'chev');
      sum.replaceChildren(ic, el('span', 'sl', text), chev);
    };
    n.append(steps, body, extra);
    const api2 = {
      node: n, v,
      step(text, live) {
        steps.classList.remove('hidden');
        const li = el('li', null, text); list.append(li); v.steps.push(text);
        head(live, live ? text + '…' : 'Đã làm ' + v.steps.length + ' bước');
        toEnd();
        return { done: (bad) => { if (bad) li.classList.add('bad'); head(false, 'Đã làm ' + v.steps.length + ' bước'); } };
      },
      text(t) { v.md = t; body.innerHTML = md(t); toEnd(); },
      typing(on) { const t = n.querySelector('.typing'); if (on && !t) { const d = el('div', 'typing'); d.append(el('i'), el('i'), el('i')); n.insertBefore(d, extra); } else if (!on && t) t.remove(); },
      error(t) { v.err = t; extra.append(el('div', 'err', t)); toEnd(); },
      suggest(opts) { v.sugg = opts; const w = el('div', 'sugg'); for (const o of opts) { const b = el('button', 'chipbtn', o); b.onclick = () => { w.remove(); send(o); }; w.append(b); } extra.append(w); toEnd(); },
    };
    for (const s of v.steps.splice(0)) api2.step(s, false).done();
    if (v.md) api2.text(v.md);
    if (v.err) api2.error(v.err);
    if (v.sugg && v.sugg.length && v === S.view[S.view.length - 1]) api2.suggest(v.sugg);
    return api2;
  }
  function renderAll() {
    const b = box(); b.replaceChildren();
    if (!S.view.length) { b.append(hello()); return; }
    for (const v of S.view) b.append(v.role === 'user' ? renderUser(v) : botView(v).node);
    toEnd();
  }

  // ---------- lưu đoạn chat (ảnh không lưu) ----------
  function save() {
    const strip = (m) => (Array.isArray(m.content) ? { ...m, content: m.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n') + ' [ảnh]' } : m);
    chrome.storage.local.set({ simiChat: { msgs: S.msgs.slice(-80).map(strip), view: S.view.slice(-40).map((v) => ({ ...v, imgs: [] })) } });
  }
  async function restore() {
    const c = (await chrome.storage.local.get('simiChat')).simiChat;
    if (c && Array.isArray(c.msgs)) { S.msgs = c.msgs; S.view = c.view || []; }
    // lịch sử bị cắt giữa chừng → bỏ tin công cụ mồ côi ở đầu
    while (S.msgs.length && S.msgs[0].role !== 'user') S.msgs.shift();
    renderAll();
  }
  $('#newChat').addEventListener('click', () => { if (S.running) stop(); S.msgs = []; S.view = []; save(); renderAll(); $('#input').focus(); });
  $('#settings').addEventListener('click', () => chrome.runtime.openOptionsPage());

  // ---------- lời dặn cho AI ----------
  function system() {
    const now = new Date().toLocaleString('vi-VN', { dateStyle: 'full', timeStyle: 'short' });
    return [
      'Bạn là SIMI – trợ lý AI chạy trong thanh bên Chrome của nhân viên công ty (UNIQ, Crénot, SIMI.vn). Trả lời tiếng Việt, xưng "em", gọi người dùng là "anh/chị" theo cách họ xưng. Bây giờ là ' + now + '.',
      'Mỗi tin nhắn có khối [Trang đang mở] cho biết người dùng đang xem trang nào – dùng nó để hiểu "trang này", "sản phẩm này".',
      'Khi người dùng ra lệnh làm việc trên web, TỰ làm bằng công cụ, không bảo người dùng tự bấm: page_snapshot để lấy mã [eN] → click / type / select_option / press_key → page_snapshot lại sau mỗi lần trang đổi. Cần trang khác thì navigate hoặc new_tab. Tìm sản phẩm: mở trang tìm kiếm của sàn (vd https://shopee.vn/search?keyword=…), đọc kết quả, mở từng sản phẩm cần xem.',
      'Người dùng đã ra lệnh thì làm luôn tới khi xong, kể cả gửi form / nhắn shop / đặt hàng khi lệnh nói rõ. Bước KHÔNG có trong lệnh mà không hoàn tác được (thanh toán, chuyển tiền, xoá dữ liệu, gửi tin cho người khác) thì hỏi trước.',
      'Không gõ mật khẩu, mã OTP, số thẻ – nhờ người dùng tự nhập rồi làm tiếp. Gặp captcha / xác minh người máy / trang chặn: DỪNG và báo người dùng tự xử lý, không tìm cách vượt.',
      'Duyệt như người: mỗi lúc một trang, không mở hàng loạt tab; nghiên cứu nhiều sản phẩm thì đi lần lượt và ghi lại số liệu. Không tự bịa số liệu – chỉ dùng số thấy trên trang (giá, đã bán, đánh giá, shop, link).',
      'Câu trả lời cuối: ngắn gọn, có số liệu cụ thể, bảng khi so sánh nhiều mục, kèm link. Khi có 2–4 hướng làm tiếp rõ ràng, gọi suggest_replies.',
      'Skill SIMI (gọi load_skill khi việc khớp, rồi làm đúng quy trình): ' + S.skills.map((s) => s.name + (s.label && s.label !== s.name ? ' (' + s.label + ')' : '')).join(', ') + '.',
    ].join('\n');
  }

  // tham số công cụ gửi lại cho model phải là JSON object: "" / hỏng / mảng → "{}" (Claude báo 400 "Input should be an object")
  function objArgs(a) {
    try { const v = JSON.parse(a || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? JSON.stringify(v) : '{}'; } catch { return '{}'; }
  }
  const fixCalls = (m) => (m.role === 'assistant' && Array.isArray(m.tool_calls)
    ? { ...m, tool_calls: m.tool_calls.map((t) => ({ ...t, function: { ...t.function, arguments: objArgs(t.function && t.function.arguments) } })) } : m);

  // lịch sử gửi đi: bỏ ảnh cũ, rút gọn kết quả công cụ của các lượt trước (đỡ tốn token, vẫn nhớ đã làm gì)
  function history() {
    const lastUser = S.msgs.map((m) => m.role).lastIndexOf('user');
    return S.msgs.map(fixCalls).map((m, i) => {
      if (i >= lastUser) return m;
      if (m.role === 'tool' && typeof m.content === 'string' && m.content.length > 600) return { ...m, content: m.content.slice(0, 600) + '…(đã rút gọn)' };
      if (Array.isArray(m.content)) return { ...m, content: m.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n') + ' [ảnh đã gửi trước đó]' };
      return m;
    });
  }

  // ---------- gọi model (stream) ----------
  async function chat(view, tools, prefix = '') {
    S.abort = new AbortController();
    const r = await api('/chat/completions', {
      method: 'POST', signal: S.abort.signal, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: S.model || undefined, stream: true, messages: [{ role: 'system', content: system() }, ...history()], tools, tool_choice: 'auto' }),
    });
    if (!r.ok) {
      let msg = ''; try { const j = await r.json(); msg = (j.error && j.error.message) || JSON.stringify(j).slice(0, 300); } catch { msg = await r.text().catch(() => ''); }
      const inner = (msg.match(/"message"\s*:\s*"((?:[^"\\]|\\.)*)"/) || [])[1] || msg;
      throw new Error(r.status === 401 ? 'Key SIMI không hợp lệ – mở Cài đặt để kiểm tra'
        : r.status === 429 ? 'SIMI đang quá tải hoặc hết lượt – thử lại sau ít phút hoặc đổi model.'
          : 'SIMI Gateway báo lỗi ' + r.status + (inner ? ': ' + inner.replace(/\\"/g, '"').slice(0, 200) : '') + '. Thử gửi lại, hoặc bấm Đoạn chat mới nếu vẫn lỗi.');
    }
    let content = ''; const calls = [];
    const apply = (choice) => {
      const d = choice.delta || choice.message || {};
      if (d.content) { content += d.content; view.text(prefix ? prefix + '\n\n' + content : content); }
      for (const tc of d.tool_calls || []) {
        const k = tc.index ?? calls.length; const c = calls[k] || (calls[k] = { id: '', type: 'function', function: { name: '', arguments: '' } });
        if (tc.id) c.id = tc.id; if (tc.function && tc.function.name) c.function.name += tc.function.name; if (tc.function && tc.function.arguments) c.function.arguments += tc.function.arguments;
      }
    };
    if (!/event-stream/.test(r.headers.get('content-type') || '')) { const j = await r.json(); for (const ch of j.choices || []) apply(ch); }
    else {
      const rd = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { value, done } = await rd.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let k; while ((k = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, k).trim(); buf = buf.slice(k + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim(); if (data === '[DONE]') continue;
          try { for (const ch of JSON.parse(data).choices || []) apply(ch); } catch { /* dòng lỗi: bỏ qua */ }
        }
      }
    }
    return { content, calls: calls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || 'call_' + Date.now() + '_' + i, function: { ...c.function, arguments: objArgs(c.function.arguments) } })) };
  }

  // ---------- gửi + vòng làm việc ----------
  async function pageContext(tab) {
    if (!tab || !SimiTools.okUrl(tab.url)) return '[Trang đang mở]\n' + (tab ? 'Trang nội bộ của Chrome (' + tab.url + ') – chưa có trang web.' : 'Không có tab.');
    try {
      const c = await SimiTools.inPage(tab.id, 'context', 1800);
      return '[Trang đang mở]\nTiêu đề: ' + c.title + '\nURL: ' + c.url + (c.captcha ? '\n⚠ Trang đang hiện captcha.' : '') + (c.selected ? '\nĐoạn người dùng đang bôi đen: ' + c.selected : '') + '\nĐầu trang: ' + c.text;
    } catch { return '[Trang đang mở]\nTiêu đề: ' + tab.title + '\nURL: ' + tab.url + ' (không đọc được nội dung)'; }
  }

  async function send(raw) {
    const input = $('#input');
    let text = String(raw ?? input.value).trim();
    if ((!text && !S.atts.length) || S.running) return;
    if (!S.model) { await loadModels(); if (!S.model) return; }
    let skill = null; const m = text.match(/^\/([\w-]+)\s*/);
    if (m && S.skills.some((s) => s.name === m[1])) { skill = m[1]; text = text.slice(m[0].length).trim() || 'Làm theo skill này với trang đang mở.'; }
    input.value = ''; autosize(); closePop();
    await refreshTab();
    const tab = S.viewTab; S.ctlTab = tab ? tab.id : null;
    const imgs = S.atts.splice(0); renderAtts();
    const ctxText = await pageContext(tab);
    let body = text + '\n\n' + ctxText;
    if (skill) body = (await loadSkill(skill)) + '\n\n---\nYêu cầu: ' + body;
    S.msgs.push({ role: 'user', content: imgs.length ? [{ type: 'text', text: body }, ...imgs.map((url) => ({ type: 'image_url', image_url: { url } }))] : body });
    const uv = { role: 'user', text, skill, imgs };
    if (!S.view.length) box().replaceChildren();
    S.view.push(uv); box().append(renderUser(uv)); toEnd(true);
    const bv = { role: 'bot', steps: [], md: '', err: '', sugg: [] }; S.view.push(bv);
    const view = botView(bv); box().append(view.node); toEnd();
    await work(view);
  }

  async function work(view) {
    S.running = true; S.stopped = false; setRunning(true);
    const ctx = {
      get tabId() { return S.ctlTab; },
      setTab: (id) => { S.ctlTab = id; S.allowed.add(id); refreshTab(); },
      loadSkill, suggest: (o) => view.suggest(o),
    };
    let said = '';
    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        const control = canControl(S.ctlTab);
        const tools = control ? SimiTools.DEFS : SimiTools.DEFS.filter((d) => ['page_snapshot', 'page_read', 'find_text', 'screenshot', 'list_tabs', 'load_skill', 'suggest_replies'].includes(d.function.name));
        view.typing(true);
        const res = await chat(view, tools, said);
        view.typing(false);
        if (res.content && res.content.trim()) said = said ? said + '\n\n' + res.content.trim() : res.content.trim();
        const msg = { role: 'assistant', content: res.content || null };
        if (res.calls.length) msg.tool_calls = res.calls;
        S.msgs.push(msg);
        if (!res.calls.length) break;
        for (const c of res.calls) {
          if (S.stopped) throw new Error('stopped');
          let args = {}; try { args = JSON.parse(c.function.arguments || '{}'); } catch { /* tham số hỏng → rỗng */ }
          const quiet = c.function.name === 'suggest_replies';
          const st = quiet ? { done() {} } : view.step(SimiTools.describe(c.function.name, args), true);
          if (!quiet) $('#controlText').textContent = 'SIMI đang ' + SimiTools.describe(c.function.name, args).toLowerCase() + '…';
          let out; let bad = false;
          try { out = await SimiTools.run(ctx, c.function.name, args); } catch (e) { out = 'Lỗi: ' + (e.message || e); bad = true; }
          st.done(bad);
          const text = typeof out === 'string' ? out : out && out.text ? out.text : JSON.stringify(out ?? '');
          S.msgs.push({ role: 'tool', tool_call_id: c.id, content: String(text).slice(0, 24000) });
          if (out && out.image) S.msgs.push({ role: 'user', content: [{ type: 'text', text: '(Ảnh chụp từ công cụ screenshot)' }, { type: 'image_url', image_url: { url: out.image } }] });
        }
        if (res.calls.every((c) => c.function.name === 'suggest_replies')) break; // trả lời xong, chỉ kèm gợi ý
        if (step === MAX_STEPS - 1) view.error('SIMI đã làm ' + MAX_STEPS + ' bước cho lệnh này. Nhắn "tiếp tục" nếu muốn làm tiếp.');
      }
    } catch (e) {
      view.typing(false);
      if (S.stopped || e.name === 'AbortError' || e.message === 'stopped') view.step('Đã dừng theo lệnh', false).done();
      else view.error(e.code === 'nokey' ? 'Chưa có key SIMI – bấm biểu tượng cài đặt để nhập.' : (e.message || String(e)));
      // lượt bị ngắt giữa chừng: bỏ lời gọi công cụ chưa có kết quả để lượt sau gửi được
      const last = S.msgs[S.msgs.length - 1];
      if (last && last.role === 'assistant' && last.tool_calls) { const done = new Set(S.msgs.filter((m) => m.role === 'tool').map((m) => m.tool_call_id)); last.tool_calls = last.tool_calls.filter((t) => done.has(t.id)); if (!last.tool_calls.length) delete last.tool_calls; }
    } finally {
      S.running = false; S.abort = null; setRunning(false); SimiTools.detach(); save();
    }
  }
  function stop() { S.stopped = true; if (S.abort) S.abort.abort(); }
  function setRunning(on) {
    $('#control').classList.toggle('hidden', !on);
    document.body.classList.toggle('working', on); // robot SIMI đảo mắt khi đang làm
    $('#controlText').textContent = 'SIMI đang làm việc trên tab này…';
    const b = $('#send'); b.classList.toggle('stopping', on); b.title = on ? 'Dừng' : 'Gửi (Enter)';
    b.innerHTML = on ? '<svg viewBox="0 0 24 24"><rect x="7.5" y="7.5" width="9" height="9" rx="1.5" fill="currentColor"/></svg>' : '<svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg>';
    ready();
  }
  function ready() { $('#send').classList.toggle('ready', !S.running && (!!$('#input').value.trim() || S.atts.length > 0)); }
  $('#stop').addEventListener('click', stop);
  $('#send').addEventListener('click', () => (S.running ? stop() : send()));

  // ---------- ô nhập: Enter gửi, / chọn skill, ảnh chụp trang ----------
  const input = $('#input');
  function autosize() { input.style.height = 'auto'; input.style.height = Math.min(180, input.scrollHeight) + 'px'; ready(); }
  function closePop() { $('#skillPop').classList.add('hidden'); S.pop = null; }
  function openPop() {
    const q = (input.value.match(/^\/([\w-]*)$/) || [])[1];
    if (q == null) return closePop();
    const list = S.skills.filter((s) => !q || s.name.includes(q.toLowerCase()) || (s.label || '').toLowerCase().includes(q.toLowerCase()));
    if (!list.length) return closePop();
    S.pop = { list, i: Math.min(S.pop ? S.pop.i : 0, list.length - 1) };
    const p = $('#skillPop'); p.replaceChildren(el('div', 'ph', 'Skill SIMI'));
    list.forEach((s, i) => {
      const b = el('button', i === S.pop.i ? 'on' : ''); b.append(el('b', null, s.label || s.name), el('small', null, '/' + s.name + (s.description ? ' · ' + s.description : '')));
      b.onmousedown = (e) => { e.preventDefault(); pick(s.name); }; p.append(b);
    });
    p.classList.remove('hidden');
  }
  function pick(name) { input.value = '/' + name + ' '; closePop(); input.focus(); autosize(); }
  input.addEventListener('input', () => { autosize(); openPop(); });
  input.addEventListener('keydown', (e) => {
    if (S.pop) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); S.pop.i = (S.pop.i + (e.key === 'ArrowDown' ? 1 : -1) + S.pop.list.length) % S.pop.list.length; openPop(); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(S.pop.list[S.pop.i].name); return; }
      if (e.key === 'Escape') { closePop(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  const menu = $('#plusMenu');
  $('#plus').addEventListener('click', (e) => { e.stopPropagation(); closePop(); menu.classList.toggle('hidden'); });
  document.addEventListener('click', (e) => { if (!menu.contains(e.target)) menu.classList.add('hidden'); });
  $('#skillBtn').addEventListener('click', () => { menu.classList.add('hidden'); if (!input.value.startsWith('/')) input.value = '/'; input.focus(); openPop(); });
  function renderAtts() {
    const a = $('#atts'); a.replaceChildren(...S.atts.map((url, i) => { const w = el('div', 'att'); const im = el('img'); im.src = url; const x = el('button', null, '×'); x.title = 'Bỏ ảnh'; x.onclick = () => { S.atts.splice(i, 1); renderAtts(); }; w.append(im, x); return w; }));
    $('#plus').classList.toggle('on', S.atts.length > 0); ready();
  }
  // ---------- đính kèm ảnh: dán (Ctrl+V), kéo thả, chọn từ máy – thu nhỏ còn cạnh dài 1600px cho nhẹ ----------
  const MAX_ATTS = 4;
  function shrink(file) {
    return new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onerror = () => rej(fr.error);
      fr.onload = () => {
        const img = new Image();
        img.onerror = () => rej(new Error('ảnh hỏng'));
        img.onload = () => {
          const k = Math.min(1, 1600 / Math.max(img.width, img.height));
          if (k === 1 && file.size < 1.5e6 && /jpe?g|png|webp/.test(file.type)) return res(fr.result);
          const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
          const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
          res(c.toDataURL('image/jpeg', 0.85));
        };
        img.src = fr.result;
      };
      fr.readAsDataURL(file);
    });
  }
  async function addFiles(files) {
    const imgs = [...files].filter((f) => f && /^image\//.test(f.type));
    if (!imgs.length) return false;
    for (const f of imgs) {
      if (S.atts.length >= MAX_ATTS) { status('bad', 'Mỗi tin gửi kèm tối đa ' + MAX_ATTS + ' ảnh'); break; }
      try { S.atts.push(await shrink(f)); } catch (e) { status('bad', 'Không đọc được ảnh: ' + e.message); }
    }
    renderAtts(); input.focus();
    return true;
  }
  input.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData && e.clipboardData.items || [])].filter((it) => it.kind === 'file').map((it) => it.getAsFile());
    if (files.some((f) => f && /^image\//.test(f.type))) { e.preventDefault(); addFiles(files); }
  });
  let dragN = 0;
  document.addEventListener('dragenter', (e) => { if ([...(e.dataTransfer && e.dataTransfer.types || [])].includes('Files')) { dragN++; document.body.classList.add('dropping'); } });
  document.addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; document.body.classList.remove('dropping'); } });
  document.addEventListener('dragover', (e) => { e.preventDefault(); });
  document.addEventListener('drop', (e) => { e.preventDefault(); dragN = 0; document.body.classList.remove('dropping'); if (e.dataTransfer) addFiles(e.dataTransfer.files); });
  $('#upload').addEventListener('click', () => { menu.classList.add('hidden'); $('#fileIn').click(); });
  $('#fileIn').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });

  $('#shot').addEventListener('click', async () => {
    menu.classList.add('hidden');
    try {
      const t = S.viewTab; if (!t || !SimiTools.okUrl(t.url)) return;
      const url = await chrome.tabs.captureVisibleTab(t.windowId, { format: 'jpeg', quality: 70 });
      if (S.atts.length < MAX_ATTS) S.atts.push(url); renderAtts(); input.focus();
    } catch (e) { status('bad', 'Không chụp được trang: ' + e.message); }
  });

  // ---------- khởi động ----------
  chrome.storage.local.get('simiSettings').then(({ simiSettings }) => { if (simiSettings && simiSettings.autoAllow === false) S.autoAllow = false; refreshTab(); });
  chrome.storage.onChanged.addListener((ch) => {
    if (ch.simiConfig) { loadModels(); loadSkills(); }
    if (ch.simiSettings) { S.autoAllow = !(ch.simiSettings.newValue && ch.simiSettings.newValue.autoAllow === false); refreshTab(); }
  });
  refreshTab(); restore(); loadModels(); loadSkills(); input.focus();
})();
