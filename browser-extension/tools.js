// SIMI cho Chrome – công cụ trình duyệt mà AI gọi (chạy trong khung bên cạnh, dùng API chrome.*).
// Bấm và phím dùng chuột / bàn phím thật qua chrome.debugger (trang nào cũng nhận, kể cả trang chặn sự kiện giả);
// không gắn được (trang chrome://, đang mở DevTools…) thì tự dùng sự kiện trong trang.
/* global chrome */
(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const MIN_NAV_GAP = 1500; // duyệt như người: tối thiểu 1,5 giây giữa 2 lần mở trang
  let lastNav = 0;

  async function inPage(tabId, name, ...args) {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['page.js'] });
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: (n, a) => globalThis.__simiPage[n](...a), args: [name, args] });
    return r ? r.result : undefined;
  }

  // ---------- chuột / bàn phím thật (chrome.debugger) ----------
  const dbg = { tab: null, timer: 0 };
  async function attach(tabId) {
    clearTimeout(dbg.timer);
    if (dbg.tab !== tabId) {
      await detach();
      await chrome.debugger.attach({ tabId }, '1.3');
      dbg.tab = tabId;
    }
    dbg.timer = setTimeout(detach, 6000); // rảnh 6 giây thì gỡ (thanh "đang gỡ lỗi" của Chrome tắt theo)
  }
  async function detach() {
    clearTimeout(dbg.timer);
    if (dbg.tab == null) return;
    const t = dbg.tab; dbg.tab = null;
    try { await chrome.debugger.detach({ tabId: t }); } catch { /* đã gỡ */ }
  }
  chrome.debugger.onDetach.addListener((src) => { if (src.tabId === dbg.tab) dbg.tab = null; });
  const cdp = (tabId, method, params) => chrome.debugger.sendCommand({ tabId }, method, params || {});

  async function realClick(tabId, x, y) {
    await attach(tabId);
    const base = { x, y, button: 'left', clickCount: 1 };
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await cdp(tabId, 'Input.dispatchMouseEvent', { ...base, type: 'mousePressed' });
    await cdp(tabId, 'Input.dispatchMouseEvent', { ...base, type: 'mouseReleased' });
  }
  const KEYS = {
    enter: ['Enter', 'Enter', 13, '\r'], tab: ['Tab', 'Tab', 9], escape: ['Escape', 'Escape', 27], esc: ['Escape', 'Escape', 27],
    backspace: ['Backspace', 'Backspace', 8], delete: ['Delete', 'Delete', 46], space: [' ', 'Space', 32, ' '],
    arrowup: ['ArrowUp', 'ArrowUp', 38], arrowdown: ['ArrowDown', 'ArrowDown', 40], arrowleft: ['ArrowLeft', 'ArrowLeft', 37], arrowright: ['ArrowRight', 'ArrowRight', 39],
    pageup: ['PageUp', 'PageUp', 33], pagedown: ['PageDown', 'PageDown', 34], home: ['Home', 'Home', 36], end: ['End', 'End', 35],
  };
  async function realKey(tabId, name) {
    const k = KEYS[String(name).toLowerCase().replace(/\s+/g, '')];
    if (!k) throw new Error('Phím chưa hỗ trợ: ' + name + ' (dùng: ' + Object.keys(KEYS).join(', ') + ')');
    await attach(tabId);
    const [key, code, kc, text] = k;
    await cdp(tabId, 'Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: kc, nativeVirtualKeyCode: kc, ...(text ? { text } : {}) });
    await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: kc, nativeVirtualKeyCode: kc });
  }

  // ---------- chờ trang tải xong ----------
  function waitLoad(tabId, timeout = 20000) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (done) return; done = true; chrome.tabs.onUpdated.removeListener(on); clearTimeout(t); setTimeout(resolve, 600); };
      const on = (id, info) => { if (id === tabId && info.status === 'complete') finish(); };
      const t = setTimeout(finish, timeout);
      chrome.tabs.onUpdated.addListener(on);
      chrome.tabs.get(tabId).then((tab) => { if (tab.status === 'complete') setTimeout(() => chrome.tabs.get(tabId).then((t2) => { if (t2.status === 'complete') finish(); }).catch(finish), 400); }).catch(finish);
    });
  }
  async function pace() { const gap = Date.now() - lastNav; if (gap < MIN_NAV_GAP) await sleep(MIN_NAV_GAP - gap); lastNav = Date.now(); }
  const normUrl = (u) => {
    const s = String(u || '').trim();
    if (/^https?:\/\//i.test(s)) return s;
    if (/^[\w-]+(\.[\w-]+)+(\/|$)/.test(s)) return 'https://' + s;
    return 'https://www.google.com/search?q=' + encodeURIComponent(s);
  };
  const okUrl = (u) => /^https?:\/\//i.test(String(u || ''));

  // ---------- định nghĩa công cụ cho model (OpenAI function calling) ----------
  const fn = (name, description, properties = {}, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } });
  const REF = { type: 'string', description: 'Mã phần tử dạng e12 lấy từ page_snapshot' };
  const DEFS = [
    fn('page_snapshot', 'Đọc tab đang điều khiển: tiêu đề, URL, các nút / ô nhập / link kèm mã [eN], và nội dung chính. Gọi trước khi bấm / gõ, và gọi lại sau mỗi lần trang đổi.', { full: { type: 'boolean', description: 'true = lấy nhiều phần tử và nội dung hơn' } }),
    fn('read_url', 'Xem chi tiết 1 link (trang sản phẩm, bài viết) trong tab chạy ngầm: tự mở, cuộn đọc hết (chữ + link), rồi đóng – 1 bước, không đụng tab người dùng đang xem. Dùng khi nghiên cứu / so sánh nhiều sản phẩm: đọc trang danh sách để lấy link rồi read_url từng link.', { url: { type: 'string', description: 'Link cần xem (lấy từ phần "Link trên trang")' } }, ['url']),
    fn('extract_cards', 'Trích thẻ sản phẩm trên trang danh sách (Shopee / Taobao / Lazada…) thành bảng có cấu trúc: tên, giá, đã bán, link. Dùng TRƯỚC khi nghiên cứu / so sánh trên trang danh sách, thay vì đọc văn bản phẳng. Tự cuộn vài nhịp để trang tải thêm thẻ.', { limit: { type: 'integer', description: 'Số thẻ tối đa, mặc định 60' } }),
    fn('page_read', 'Đọc chữ của tab (bài viết, mô tả sản phẩm, bảng giá…). all=true: tự cuộn HẾT trang từ đầu tới cuối (1 bước, tối đa ~25 giây) để trang tải đủ mô tả, thông số, đánh giá rồi đọc tất cả – dùng khi cần xem / tổng hợp / đánh giá cả trang hoặc sản phẩm, thay vì cuộn từng màn.', { all: { type: 'boolean', description: 'true = tự cuộn hết trang rồi đọc (nên dùng cho trang sản phẩm, bài dài)' }, sheet: { type: 'string', description: 'Google Sheets: tên trang tính cần đọc (không cần bấm sang); bỏ trống = trang đang mở' }, max: { type: 'integer', description: 'Số ký tự tối đa, mặc định 20000 (all: 40000)' } }),
    fn('find_text', 'Tìm các dòng chữ trên trang có chứa từ khoá.', { text: { type: 'string' } }, ['text']),
    fn('click', 'Bấm vào phần tử theo mã [eN].', { ref: REF }, ['ref']),
    fn('type', 'Điền chữ vào ô nhập theo mã [eN] (thay nội dung cũ). submit=true để bấm Enter sau khi điền (vd ô tìm kiếm).', { ref: REF, text: { type: 'string' }, submit: { type: 'boolean' } }, ['ref', 'text']),
    fn('select_option', 'Chọn một mục trong ô chọn <select> theo mã [eN].', { ref: REF, value: { type: 'string', description: 'Chữ hoặc giá trị của mục' } }, ['ref', 'value']),
    fn('press_key', 'Bấm một phím: Enter, Tab, Escape, Backspace, ArrowDown, ArrowUp, PageDown, PageUp, Home, End.', { key: { type: 'string' } }, ['key']),
    fn('scroll', 'Cuộn trang (hoặc khung chứa phần tử ref).', { direction: { type: 'string', enum: ['down', 'up', 'top', 'bottom'] }, ref: REF }, ['direction']),
    fn('navigate', 'Mở địa chỉ web (hoặc từ khoá → tìm Google) trong tab đang điều khiển.', { url: { type: 'string' } }, ['url']),
    fn('go_back', 'Quay lại trang trước.'),
    fn('new_tab', 'Mở tab mới với địa chỉ web và chuyển sang điều khiển tab đó.', { url: { type: 'string' } }, ['url']),
    fn('list_tabs', 'Liệt kê các tab đang mở (id, tiêu đề, URL).'),
    fn('switch_tab', 'Chuyển sang điều khiển tab khác theo id (lấy từ list_tabs).', { tab_id: { type: 'integer' } }, ['tab_id']),
    fn('wait', 'Chờ vài giây cho trang tải thêm (tối đa 10).', { seconds: { type: 'number' } }, ['seconds']),
    fn('screenshot', 'Chụp phần đang hiển thị của tab để xem bằng mắt (ảnh, biểu đồ, bố cục).'),
    fn('load_skill', 'Nạp hướng dẫn chi tiết của một skill SIMI rồi làm theo đúng quy trình trong đó.', { name: { type: 'string' } }, ['name']),
    fn('update_plan', 'Lập / cập nhật kế hoạch cho việc nhiều bước (hiện thành danh sách việc cho người dùng xem). steps = toàn bộ danh sách việc (gửi khi lập mới hoặc đổi hướng); done = số thứ tự các việc vừa xong (bắt đầu từ 1).', { steps: { type: 'array', items: { type: 'string' }, description: 'Danh sách việc, mỗi việc 1 câu ngắn' }, done: { type: 'array', items: { type: 'integer' }, description: 'Số thứ tự việc đã xong' } }),
    fn('save_note', 'Ghi 1 phát hiện / số liệu vào sổ ghi chép của việc này (tên mẫu, giá, thông số, lượt bán, link, kết luận…). Sổ luôn được gửi kèm và không bị thu gọn – câu trả lời cuối viết từ sổ.', { text: { type: 'string', description: '1–3 dòng, kèm link nguồn nếu có' } }, ['text']),
    fn('suggest_replies', 'Hiện 2–4 nút gợi ý câu trả lời tiếp theo cho người dùng bấm (mỗi gợi ý ngắn, viết như lời người dùng nói).', { options: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 4 } }, ['options']),
  ];
  const LABEL = {
    read_url: 'Xem chi tiết', extract_cards: 'Trích thẻ sản phẩm', page_snapshot: 'Đọc trang', page_read: 'Đọc nội dung', find_text: 'Tìm chữ', click: 'Bấm', type: 'Điền', select_option: 'Chọn', press_key: 'Bấm phím',
    scroll: 'Cuộn', navigate: 'Mở trang', go_back: 'Quay lại', new_tab: 'Mở tab mới', list_tabs: 'Xem các tab', switch_tab: 'Chuyển tab', wait: 'Chờ',
    screenshot: 'Chụp màn hình', load_skill: 'Nạp skill', suggest_replies: 'Gợi ý', update_plan: 'Lập kế hoạch', save_note: 'Ghi chép',
  };

  // ctx: { tabId (tab đang điều khiển, có thể đổi), setTab(id), loadSkill(name), suggest(options) }
  async function run(ctx, name, args = {}) {
    const tabId = ctx.tabId;
    const needTab = !['list_tabs', 'switch_tab', 'new_tab', 'read_url', 'load_skill', 'suggest_replies', 'update_plan', 'save_note', 'wait'].includes(name);
    if (needTab) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab) return 'Tab đang điều khiển đã đóng – gọi list_tabs rồi switch_tab, hoặc new_tab.';
      if (!okUrl(tab.url) && !['navigate', 'go_back'].includes(name)) return 'Tab đang ở trang nội bộ của Chrome (' + (tab.url || 'trống') + ') – không thao tác được; dùng navigate để mở trang web.';
    }
    switch (name) {
      case 'page_snapshot': return inPage(tabId, 'snapshot', 14000, !!args.full);
      case 'extract_cards': return inPage(tabId, 'extractCards', Math.min(80, Number(args.limit) || 60));
      case 'page_read': return args.all ? inPage(tabId, 'readAll', Math.min(60000, Number(args.max) || 40000), String(args.sheet || '')) : inPage(tabId, 'read', Math.min(60000, Number(args.max) || 20000), String(args.sheet || ''));
      case 'find_text': { const r = await inPage(tabId, 'findText', args.text); return r.length ? r.join('\n') : 'Không thấy "' + args.text + '" trên trang.'; }
      case 'click': {
        const at = await inPage(tabId, 'locate', args.ref);
        if (at.error) return at.error;
        const before = await chrome.tabs.get(tabId).catch(() => null);
        await inPage(tabId, 'cursor', at.x, at.y, 'click');
        try { if (at.covered) throw new Error('bị che'); await sleep(250); await realClick(tabId, at.x, at.y); } catch { await inPage(tabId, 'jsClick', args.ref); }
        await sleep(900);
        const after = await chrome.tabs.get(tabId).catch(() => null);
        const moved = before && after && before.url !== after.url;
        const cap = await inPage(tabId, 'captcha').catch(() => false);
        return 'Đã bấm [' + args.ref + '] "' + at.label + '". '
          + (moved ? 'Trang đã chuyển tới: ' + after.title + ' (' + after.url + '). Gọi page_snapshot để đọc trang mới.'
            : 'Trang chưa chuyển địa chỉ' + (after ? ' (vẫn ở: ' + after.title + ')' : '') + ' – có thể đã mở hộp thoại / đổi nội dung tại chỗ; gọi page_snapshot nếu cần xem kết quả.')
          + (cap ? '\n⚠ Trang đang hiện CAPTCHA / XÁC MINH – dừng, báo người dùng tự xử lý.' : '');
      }
      case 'type': {
        const at = await inPage(tabId, 'locate', args.ref);
        if (at.error) return at.error;
        if (at.sensitive) return 'BỎ QUA: [' + args.ref + '] là ô mật khẩu / OTP / số thẻ – nhờ người dùng tự nhập vào trang, không gõ thay.';
        await inPage(tabId, 'cursor', at.x, at.y, 'type');
        const r = await inPage(tabId, 'fill', args.ref, String(args.text ?? ''));
        if (r !== 'ok') return r;
        if (args.submit) {
          await inPage(tabId, 'focusRef', args.ref);
          try { await realKey(tabId, 'enter'); } catch { await inPage(tabId, 'submitFrom', args.ref); }
          await sleep(500); await waitLoad(tabId, 12000);
          return 'Đã điền và bấm Enter. Gọi page_snapshot để xem kết quả.';
        }
        return 'Đã điền "' + String(args.text).slice(0, 80) + '" vào [' + args.ref + '].';
      }
      case 'select_option': return inPage(tabId, 'setOption', args.ref, args.value);
      case 'press_key': {
        try { await realKey(tabId, args.key); } catch (e) {
          if (String(args.key).toLowerCase() !== 'enter') return 'Không bấm được phím: ' + e.message;
          return inPage(tabId, 'submitFrom', null);
        }
        await sleep(400); return 'Đã bấm ' + args.key + '.';
      }
      case 'scroll': { const r = await inPage(tabId, 'scroll', args.ref || null, args.direction || 'down', 0.8); return r.error || 'Đã cuộn ' + r.moved + 'px (vị trí ' + r.pos + '/' + r.max + ').'; }
      case 'navigate': { await pace(); await chrome.tabs.update(tabId, { url: normUrl(args.url) }); await waitLoad(tabId); const t = await chrome.tabs.get(tabId); const snap = await inPage(tabId, 'snapshot', 6000, false).catch(() => ''); return 'Đã mở: ' + t.title + ' (' + t.url + ').' + (snap ? '\n\n' + snap : ' Gọi page_snapshot để đọc.'); }
      case 'go_back': { await pace(); await chrome.tabs.goBack(tabId).catch(() => {}); await waitLoad(tabId, 10000); const t = await chrome.tabs.get(tabId); return 'Đã quay lại: ' + t.title + ' (' + t.url + ').'; }
      case 'read_url': {
        const url = normUrl(args.url); if (!okUrl(url)) return 'Link không hợp lệ: ' + args.url;
        await pace();
        const t = await chrome.tabs.create({ url, active: false });
        try {
          await waitLoad(t.id, 25000);
          const info = await chrome.tabs.get(t.id).catch(() => null);
          if (!info || !okUrl(info.url)) return 'Không mở được ' + url;
          return await inPage(t.id, 'readAll', 30000, '');
        } finally { chrome.tabs.remove(t.id).catch(() => {}); }
      }
      case 'new_tab': { await pace(); const t = await chrome.tabs.create({ url: normUrl(args.url), active: true }); ctx.setTab(t.id); await waitLoad(t.id); const t2 = await chrome.tabs.get(t.id); const snap = await inPage(t.id, 'snapshot', 6000, false).catch(() => ''); return 'Đã mở tab mới [' + t.id + ']: ' + t2.title + ' (' + t2.url + '). Đang điều khiển tab này.' + (snap ? '\n\n' + snap : ''); }
      case 'list_tabs': { const tabs = await chrome.tabs.query({ currentWindow: true }); return tabs.map((t) => '[' + t.id + ']' + (t.id === tabId ? ' (đang điều khiển)' : '') + (t.active ? ' (đang xem)' : '') + ' ' + (t.title || '') + ' – ' + (t.url || '')).join('\n'); }
      case 'switch_tab': { const t = await chrome.tabs.get(Number(args.tab_id)).catch(() => null); if (!t) return 'Không có tab ' + args.tab_id; await chrome.tabs.update(t.id, { active: true }); ctx.setTab(t.id); return 'Đang điều khiển tab [' + t.id + ']: ' + t.title + ' (' + t.url + ').'; }
      case 'wait': await sleep(Math.max(0.2, Math.min(10, Number(args.seconds) || 1)) * 1000); return 'Đã chờ.';
      case 'screenshot': {
        const tab = await chrome.tabs.get(tabId);
        if (!tab.active) await chrome.tabs.update(tabId, { active: true });
        await sleep(300);
        const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 70 });
        return { text: 'Ảnh chụp phần đang hiển thị của "' + tab.title + '".', image: url };
      }
      case 'load_skill': return ctx.loadSkill(String(args.name || '').replace(/^[/$]/, ''));
      case 'update_plan': return ctx.plan(Array.isArray(args.steps) ? args.steps.map(String).filter(Boolean).slice(0, 15) : null, Array.isArray(args.done) ? args.done.map(Number) : []);
      case 'save_note': { const t = String(args.text || '').trim(); if (!t) return 'Ghi chú trống.'; return ctx.note(t.slice(0, 1200)); }
      case 'suggest_replies': ctx.suggest((args.options || []).map(String).filter(Boolean).slice(0, 4)); return 'Đã hiện gợi ý.';
      default: return 'Không có công cụ ' + name;
    }
  }

  const describe = (name, args = {}) => {
    const l = LABEL[name] || name;
    if (name === 'page_read' && args.sheet) return 'Đọc trang tính "' + String(args.sheet).slice(0, 40) + '"';
    if (name === 'page_read' && args.all) return 'Đọc hết trang (tự cuộn từ đầu tới cuối)';
    if (name === 'click' || name === 'select_option') return l + ' [' + (args.ref || '') + ']';
    if (name === 'type') return l + ' "' + String(args.text || '').slice(0, 40) + '"';
    if (name === 'save_note') return 'Ghi chép: ' + String(args.text || '').replace(/\s+/g, ' ').slice(0, 60);
    if (name === 'read_url') return l + ' ' + String(args.url || '').replace(/^https?:\/\/(www\.)?/, '').slice(0, 48);
    if (name === 'navigate' || name === 'new_tab') return l + ' ' + String(args.url || '').replace(/^https?:\/\//, '').slice(0, 48);
    if (name === 'press_key') return l + ' ' + (args.key || '');
    if (name === 'find_text') return l + ' "' + String(args.text || '').slice(0, 30) + '"';
    if (name === 'load_skill') return l + ' ' + (args.name || '');
    return l;
  };

  globalThis.SimiTools = { DEFS, run, describe, inPage, detach, okUrl };
})();
