// SIMI cho Chrome – phần chạy TRONG trang web (thế giới riêng của extension, trang không đọc được).
// Đọc trang thành văn bản gọn có mã [eN] cho từng nút / ô nhập, bấm, điền, cuộn, nhận biết captcha và ô nhạy cảm.
// Được nạp lại mỗi lần cần (an toàn khi nạp nhiều lần).
(() => {
  if (globalThis.__simiPage && globalThis.__simiPage.v === 7) return;
  const clean = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);
  // link rút gọn: Taobao / Tmall chỉ giữ mã sản phẩm, Shopee / Lazada / Tiki bỏ tham số theo dõi
  const tidyUrl = (href) => {
    try {
      const u = new URL(href, location.href);
      if (!/^https?:$/.test(u.protocol)) return '';
      if (/(^|\.)(taobao|tmall)\.com$/.test(u.hostname) && u.searchParams.get('id')) return u.origin + u.pathname + '?id=' + u.searchParams.get('id');
      if (/(^|\.)(shopee|lazada|tiki)\./.test(u.hostname)) return u.origin + u.pathname;
      u.hash = ''; return u.href.slice(0, 220);
    } catch { return ''; }
  };
  const vis = (el) => {
    const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false;
    const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  };
  const byRef = (ref) => document.querySelector('[data-simi-ref="' + String(ref).replace(/[^\w-]/g, '') + '"]');
  const label = (el) => clean(el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText)
    || (el.tagName === 'SELECT' ? '' : el.innerText) || (el.tagName === 'SELECT' ? '' : el.value) || el.getAttribute('placeholder')
    || el.getAttribute('title') || el.getAttribute('alt') || (el.querySelector && el.querySelector('img[alt]') && el.querySelector('img[alt]').alt) || el.name || '', 90);
  const SEL = 'a[href],button,input:not([type=hidden]),textarea,select,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=radio],[role=switch],[role=combobox],[role=textbox],[role=searchbox],[contenteditable=""],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"])';
  const NAVSEL = 'nav,aside,header,footer,[role=navigation],[role=banner],[role=contentinfo],[role=menubar]';

  // ô không được để AI gõ thay: mật khẩu, mã OTP, số thẻ / CVV
  const SENSITIVE = /^(current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp|cc-exp-month|cc-exp-year)$/i;
  const sensitive = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const type = (el.getAttribute('type') || '').toLowerCase();
    const hint = [el.getAttribute('autocomplete'), el.name, el.id, el.getAttribute('aria-label'), el.getAttribute('placeholder')].join(' ').toLowerCase();
    return type === 'password' || SENSITIVE.test(el.getAttribute('autocomplete') || '') || /\b(otp|cvv|cvc|card.?number|số thẻ|mã xác (thực|nhận))\b/.test(hint);
  };

  // trang đang chặn bằng captcha / xác minh người máy
  function captcha() {
    if (document.querySelector('iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="turnstile"],iframe[src*="captcha"],.g-recaptcha,.h-captcha,.cf-turnstile,#captcha,[id*="captcha" i]')) return true;
    const t = clean(document.body ? document.body.innerText : '', 3000).toLowerCase();
    return /captcha|xác minh bạn là người|verify you are (a )?human|i'?m not a robot|kéo thanh trượt|slide to (verify|complete)|unusual traffic|lưu lượng truy cập bất thường/.test(t)
      || /\/(verify|captcha)\b|traffic\/error/.test(location.pathname);
  }

  function snapshot(maxChars = 14000, full = false) {
    let seq = globalThis.__simiRefSeq || 0;
    const out = []; const vh = innerHeight;
    const els = [...document.querySelectorAll(SEL)].filter(vis);
    // thẻ sản phẩm kiểu Shopee / app web: div có con trỏ bàn tay → cũng đưa vào (chỉ lớp ngoài cùng)
    const has = new Set(els);
    const pointer = (e) => e && e.nodeType === 1 && getComputedStyle(e).cursor === 'pointer';
    for (const el of [...document.querySelectorAll('div,span,li,img,label,svg')].slice(0, 4000)) {
      if (els.length >= (full ? 600 : 300)) break;
      if (has.has(el) || !pointer(el) || pointer(el.parentElement) || el.closest(SEL) || el.querySelector(SEL) || !vis(el)) continue;
      els.push(el); has.add(el);
    }
    for (const f of document.querySelectorAll('input[type=file]')) if (!has.has(f)) { els.push(f); has.add(f); }
    const FIELD = /^(INPUT|TEXTAREA|SELECT)$/;
    const prio = (el) => {
      if (el.closest('[role=dialog],dialog[open],[aria-modal=true]')) return 0;
      const r = el.getBoundingClientRect(); const off = r.bottom < 0 || r.top > vh ? 0.5 : 0;
      if (el.closest(NAVSEL)) return 4 + off;
      const role = el.getAttribute('role') || '';
      if (FIELD.test(el.tagName) || el.isContentEditable || /^(textbox|searchbox|combobox|checkbox|radio|switch|option)$/.test(role)) return 1 + off;
      if (el.tagName !== 'A' && role !== 'link') return 2 + off;
      return 3 + off;
    };
    const limit = full ? 600 : 300;
    const ranked = els.map((el, i) => ({ el, i, p: prio(el) })).sort((x, y) => x.p - y.p || x.i - y.i).map((x) => x.el).slice(0, limit);
    for (const el of ranked) {
      let ref = el.getAttribute('data-simi-ref'); if (!ref) { ref = 'e' + (++seq); el.setAttribute('data-simi-ref', ref); }
      const tag = el.tagName.toLowerCase(); const type = (el.getAttribute('type') || '').toLowerCase();
      const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'select' ? 'select' : tag === 'textarea' || (tag === 'input' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color'].includes(type)) || el.isContentEditable ? 'textbox' : tag === 'input' ? type : tag);
      let line = '[' + ref + '] ' + (/^(div|span|li|img|label|svg|td|tr|p|section|article)$/.test(role) ? 'clickable' : role) + ' "' + label(el) + '"';
      const ph = el.getAttribute('placeholder'); if (ph && !line.includes(clean(ph, 90))) line += ' (gợi ý: ' + clean(ph, 50) + ')';
      if (sensitive(el)) line += ' (ô nhạy cảm – người dùng tự nhập)';
      else if (role === 'textbox' && el.value) line += ' = "' + clean(el.value, 60) + '"';
      if (type === 'checkbox' || type === 'radio' || role === 'checkbox' || role === 'switch') line += el.checked || el.getAttribute('aria-checked') === 'true' ? ' ✓' : ' ☐';
      if (tag === 'select') line += ' = "' + clean(el.options[el.selectedIndex] && el.options[el.selectedIndex].text, 40) + '" (' + [...el.options].slice(0, 8).map((o) => clean(o.text, 25)).join(' | ') + ')';
      if (tag === 'a') { const h = el.getAttribute('href') || ''; if (h && !h.startsWith('javascript')) line += ' → ' + (tidyUrl(h) || clean(h, 90)); }
      if (el.disabled) line += ' (khoá)';
      const r = el.getBoundingClientRect(); if (r.bottom < 0 || r.top > vh) line += ' ·ngoài màn hình';
      out.push(line);
    }
    globalThis.__simiRefSeq = seq;
    const heads = [...document.querySelectorAll('h1,h2,h3')].filter(vis).slice(0, 25).map((h) => h.tagName + ': ' + clean(h.innerText, 100));
    const main = document.querySelector('main,article,[role=main]') || document.body;
    const text = clean(main ? main.innerText : '', full ? 8000 : 2500);
    const dlg = [...document.querySelectorAll('[role=dialog],dialog[open],[aria-modal=true]')].filter(vis).map((d) => 'Hộp thoại đang mở: ' + clean(d.innerText, 200));
    const gdoc = location.hostname === 'docs.google.com' && /^\/(spreadsheets|document|presentation)\/d\//.test(location.pathname);
    const head = (captcha() ? '⚠ TRANG ĐANG HIỆN CAPTCHA / XÁC MINH NGƯỜI MÁY – dừng thao tác, báo người dùng tự xử lý.\n' : '')
      + (gdoc ? 'ℹ Đây là Google Sheets / Docs / Slides: nội dung vẽ trên canvas nên không có ở đây – gọi page_read để lấy dữ liệu (bảng dạng CSV / chữ tài liệu).\n' : '')
      + 'Trang: ' + document.title + '\nURL: ' + location.href + '\nCuộn: ' + Math.round(scrollY) + '/' + Math.max(0, document.documentElement.scrollHeight - vh) + 'px\n'
      + (dlg.length ? dlg.join('\n') + '\n' : '') + (heads.length ? '\nTiêu đề:\n' + heads.join('\n') + '\n' : '');
    const body = '\nNội dung chính (rút gọn):\n' + text;
    let list = out; let tail = '';
    while (list.length && head.length + body.length + list.join('\n').length + 120 > maxChars) list = list.slice(0, Math.floor(list.length * 0.85));
    if (list.length < out.length) tail = '\n…(còn ' + (out.length - list.length) + ' phần tử menu / ngoài màn hình – gọi page_snapshot {full:true} nếu cần)';
    return head + '\nPhần tử thao tác được (dùng mã [eN]):\n' + list.join('\n') + tail + body;
  }

  // đoạn ngắn về trang đang xem – gửi kèm mỗi tin nhắn để SIMI luôn biết anh đang ở đâu
  function context(max = 1800) {
    const main = document.querySelector('main,article,[role=main]') || document.body;
    const sel = clean(getSelection ? String(getSelection()) : '', 1500);
    const gdoc = location.hostname === 'docs.google.com' && /^\/(spreadsheets|document|presentation)\/d\//.test(location.pathname);
    return { title: document.title, url: location.href, selected: sel, text: gdoc ? '(Google Sheets / Docs – nội dung không đọc được từ màn hình; gọi page_read để lấy dữ liệu)' : clean(main ? main.innerText : '', max), captcha: captcha() };
  }

  // Google Sheets / Docs / Slides vẽ nội dung lên canvas → innerText không có số liệu. Lấy bằng link xuất của chính Google
  // (fetch cùng trang, dùng phiên đăng nhập sẵn có) – không mở tab mới, không tạo file.
  async function googleText(max, sheet) {
    if (location.hostname !== 'docs.google.com') return null;
    const m = location.pathname.match(/^\/(spreadsheets|document|presentation)\/d\/([\w-]+)/);
    if (!m) return null;
    const [, kind, id] = m;
    const gid = (location.hash.match(/gid=(\d+)/) || location.search.match(/gid=(\d+)/) || [])[1] || '0';
    // các trang tính của file (thanh tab dưới cùng) – để đọc trang khác theo tên mà không cần bấm sang
    const tabs = kind === 'spreadsheets' ? [...new Set([...document.querySelectorAll('.docs-sheet-tab-name')].map((n) => n.textContent.trim()).filter(Boolean))] : [];
    const active = kind === 'spreadsheets' ? ((document.querySelector('.docs-sheet-active-tab .docs-sheet-tab-name') || {}).textContent || '').trim() : '';
    const want = sheet ? (tabs.find((t) => t.toLowerCase() === String(sheet).toLowerCase()) || tabs.find((t) => t.toLowerCase().includes(String(sheet).toLowerCase())) || String(sheet)) : '';
    const url = kind === 'spreadsheets' ? '/spreadsheets/d/' + id + '/gviz/tq?tqx=out:csv&' + (want ? 'sheet=' + encodeURIComponent(want) : 'gid=' + gid)
      : kind === 'document' ? '/document/d/' + id + '/export?format=txt' : '/presentation/d/' + id + '/export/txt';
    try {
      const r = await fetch(url, { credentials: 'include' });
      if (!r.ok) return null;
      let t = await r.text();
      if (/^\s*<(!doctype|html)/i.test(t)) return null; // bị chuyển sang trang đăng nhập / không có quyền xuất
      const what = kind === 'spreadsheets' ? 'Bảng tính – trang tính "' + (want || active || 'đang mở') + '" (dạng CSV: mỗi dòng là 1 hàng, ô cách nhau bằng dấu phẩy)'
        + (tabs.length ? '\nCác trang tính trong file: ' + tabs.join(' | ') + ' (đọc trang khác: page_read {sheet: "tên"})' : '') : kind === 'document' ? 'Tài liệu (toàn bộ chữ)' : 'Bài trình chiếu (chữ của mọi trang)';
      if (t.length > max) t = t.slice(0, max) + '\n…(còn nữa, đã cắt ở ' + max + ' ký tự)';
      return 'Trang: ' + document.title + '\nURL: ' + location.href + '\n' + what + ':\n\n' + t;
    } catch { return null; }
  }

  async function read(max = 20000, sheet = '') {
    const g = await googleText(max, sheet); if (g) return g;
    const m = document.querySelector('main,article,[role=main]') || document.body;
    return ('Trang: ' + document.title + '\nURL: ' + location.href + '\n\n' + (m ? m.innerText : '')).slice(0, max);
  }

  // đọc HẾT trang: tự cuộn từ đầu tới cuối (Shopee / Taobao… chỉ tải mô tả, thông số, đánh giá khi cuộn tới),
  // gom chữ sau mỗi lần cuộn (bỏ dòng trùng), tối đa ~25 giây, xong trả trang về chỗ cũ
  async function readAll(max = 40000, sheet = '') {
    const g = await googleText(max, sheet); if (g) return g; // Google Sheets / Docs: không cần cuộn
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const canScroll = (e) => { const st = getComputedStyle(e); return /(auto|scroll|overlay)/.test(st.overflowY) && e.scrollHeight > e.clientHeight + 50; };
    let box = document.scrollingElement || document.documentElement;
    if (box.scrollHeight <= innerHeight + 50) { // trang cuộn trong 1 khung con (web app) → chọn khung cuộn lớn nhất
      let best = null, area = 0;
      for (const e of document.querySelectorAll('div,main,section,article')) { if (!canScroll(e)) continue; const r = e.getBoundingClientRect(); const a = r.width * r.height; if (a > area) { area = a; best = e; } }
      if (best) box = best;
    }
    const view = box === document.scrollingElement || box === document.documentElement ? innerHeight : box.clientHeight;
    const start = box.scrollTop; const seen = new Set(); const lines = [];
    const links = new Map();
    const tidy = tidyUrl;
    const grabLinks = () => {
      for (const a of document.querySelectorAll('a[href]')) {
        if (links.size >= 200 || a.closest('nav,header,footer,[role=navigation]')) continue;
        const text = clean(a.innerText || a.getAttribute('title') || a.getAttribute('aria-label') || (a.querySelector('img[alt]') || {}).alt || '', 110);
        if (text.length < 6) continue;
        const h = tidy(a.getAttribute('href')); if (!h || h === location.href || links.has(h)) continue;
        links.set(h, text);
      }
    };
    const grab = () => { grabLinks(); for (const l of (document.body ? document.body.innerText : '').split('\n')) { const t = l.trim(); if (t.length > 1 && !seen.has(t)) { seen.add(t); lines.push(t); } } };
    box.scrollTop = 0; await sleep(250); grab();
    const t0 = Date.now(); let steps = 0; let stuck = 0;
    while (Date.now() - t0 < 25000 && steps < 90) {
      const before = box.scrollTop;
      box.scrollTop = before + view * 0.9; window.dispatchEvent(new Event('scroll'));
      await sleep(320); grab(); steps++;
      if (Math.abs(box.scrollTop - before) < 2) { // chạm đáy: chờ trang tải thêm 1 nhịp, vẫn không cuộn được nữa thì xong
        await sleep(800); grab();
        if (Math.abs(box.scrollTop - before) < 2 && box.scrollTop + view >= box.scrollHeight - 4 && ++stuck >= 2) break;
      } else stuck = 0;
    }
    const secs = Math.round((Date.now() - t0) / 1000);
    box.scrollTop = start;
    const alts = [...new Set([...document.images].filter((i) => i.naturalWidth > 200 && (i.alt || '').trim().length > 3).map((i) => clean(i.alt, 120)))].slice(0, 30);
    const done = Date.now() - t0 < 25000 && steps < 90;
    let text = lines.join('\n');
    let linkText = [...links].map(([h, t]) => '- ' + t + ' → ' + h).join('\n');
    if (linkText.length > 16000) linkText = linkText.slice(0, 16000) + '\n…(còn nữa)';
    const room = Math.max(8000, max - linkText.length);
    if (text.length > room) text = text.slice(0, room) + '\n…(còn nữa, đã cắt ở ' + room + ' ký tự)';
    return 'Trang: ' + document.title + '\nURL: ' + location.href + '\nĐã tự cuộn ' + steps + ' lần trong ' + secs + ' giây' + (done ? ' – đã tới cuối trang.' : ' – trang rất dài / tải vô tận, mới đọc tới đây.')
      + '\nLưu ý: mô tả sản phẩm dạng ẢNH thì không có chữ ở đây – cần xem thì cuộn tới đó rồi gọi screenshot.\n\nNội dung toàn trang:\n' + text
      + (alts.length ? '\n\nẢnh có chú thích:\n' + alts.join('\n') : '')
      + (links.size ? '\n\nLink trên trang (sản phẩm / bài viết – dùng read_url để xem chi tiết từng link):\n' + linkText : '')
      + (captcha() ? '\n\n⚠ TRANG ĐANG HIỆN CAPTCHA / XÁC MINH NGƯỜI MÁY – dừng, báo người dùng tự xử lý.' : '');
  }

  // tìm phần tử theo mã, cuộn vào giữa màn hình, trả toạ độ tâm (để bấm bằng chuột thật)
  function locate(ref) {
    const el = byRef(ref);
    if (!el) return { error: 'Không thấy phần tử ' + ref + ' – trang đã đổi, gọi page_snapshot lấy mã mới' };
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    const x = Math.round(r.left + Math.min(r.width / 2, Math.max(4, r.width - 4))), y = Math.round(r.top + r.height / 2);
    const top = document.elementFromPoint(x, y);
    return { x, y, covered: !!(top && top !== el && !el.contains(top) && !top.contains(el)), sensitive: sensitive(el), label: label(el) };
  }

  function jsClick(ref) {
    const el = byRef(ref); if (!el) return 'Không thấy ' + ref + ' (gọi page_snapshot lấy mã mới)';
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect(); const o = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
    for (const t of ['pointerdown', 'mousedown']) el.dispatchEvent(t.startsWith('pointer') ? new PointerEvent(t, { ...o, pointerType: 'mouse', isPrimary: true }) : new MouseEvent(t, o));
    if (typeof el.focus === 'function') el.focus();
    for (const t of ['pointerup', 'mouseup']) el.dispatchEvent(t.startsWith('pointer') ? new PointerEvent(t, { ...o, pointerType: 'mouse', isPrimary: true }) : new MouseEvent(t, o));
    el.click();
    return 'ok';
  }

  // điền thẳng nội dung (ô nhập, ô văn bản, vùng soạn thảo) – chạy đúng với trang React / Vue
  function fill(ref, text) {
    const el = byRef(ref); if (!el) return 'Không thấy ' + ref + ' (gọi page_snapshot lấy mã mới)';
    if (sensitive(el)) return 'BỎ QUA: đây là ô mật khẩu / OTP / số thẻ – nhờ người dùng tự nhập, không gõ thay.';
    el.scrollIntoView({ block: 'center' }); el.focus();
    if (/^(INPUT|TEXTAREA)$/.test(el.tagName)) {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
      return 'ok';
    }
    const ed = el.isContentEditable ? el : el.querySelector('[contenteditable=""],[contenteditable=true]');
    if (ed) {
      ed.focus(); const r = document.createRange(); r.selectNodeContents(ed); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      if (!document.execCommand('insertText', false, text)) { ed.textContent = text; ed.dispatchEvent(new InputEvent('input', { bubbles: true })); }
      return 'ok';
    }
    return 'Phần tử ' + ref + ' không phải ô nhập';
  }

  function focusRef(ref) { const el = byRef(ref); if (!el) return false; el.scrollIntoView({ block: 'center' }); el.focus(); return !sensitive(el); }

  // Enter khi không gửi được phím thật: gửi form chứa ô đang chọn
  function submitFrom(ref) {
    const el = ref ? byRef(ref) : document.activeElement;
    const form = el && el.closest && el.closest('form');
    if (form) { if (form.requestSubmit) form.requestSubmit(); else form.submit(); return 'đã gửi form'; }
    for (const t of ['keydown', 'keypress', 'keyup']) (el || document.body).dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    return 'đã gửi phím Enter (giả lập)';
  }

  function setOption(ref, value) {
    const el = byRef(ref); if (!el) return 'Không thấy ' + ref;
    if (el.tagName !== 'SELECT') return 'Phần tử ' + ref + ' không phải ô chọn – bấm vào rồi chọn mục';
    const v = String(value).toLowerCase();
    const o = [...el.options].find((x) => x.value.toLowerCase() === v || x.text.trim().toLowerCase() === v) || [...el.options].find((x) => x.text.toLowerCase().includes(v));
    if (!o) return 'Không có lựa chọn "' + value + '" (có: ' + [...el.options].map((x) => x.text.trim()).slice(0, 12).join(' | ') + ')';
    el.value = o.value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
    return 'ok';
  }

  // cuộn đúng khung có thanh cuộn riêng (danh sách, hộp thoại…), không chỉ cả trang
  function scroll(ref, dir, amount) {
    const el = ref ? byRef(ref) : document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    if (ref && !el) return { error: 'Không thấy ' + ref };
    const can = (e) => { if (!e || e === document.body || e === document.documentElement) return false; const s = getComputedStyle(e); return /(auto|scroll|overlay)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 2; };
    let box = el; while (box && !can(box)) box = box.parentElement;
    const tgt = box || document.scrollingElement || document.documentElement;
    const before = tgt.scrollTop; const step = (amount || 0.8) * (box ? box.clientHeight : innerHeight);
    if (dir === 'top') tgt.scrollTop = 0; else if (dir === 'bottom') tgt.scrollTop = tgt.scrollHeight; else tgt.scrollTop = before + (dir === 'up' ? -step : step);
    if (!box) window.dispatchEvent(new Event('scroll'));
    return { moved: Math.round(tgt.scrollTop - before), pos: Math.round(tgt.scrollTop), max: Math.round(tgt.scrollHeight - tgt.clientHeight) };
  }

  function findText(q) {
    const s = String(q || '').toLowerCase(); if (!s) return [];
    const main = document.body ? document.body.innerText : ''; const lines = main.split('\n').map((l) => l.trim()).filter(Boolean);
    return lines.filter((l) => l.toLowerCase().includes(s)).slice(0, 30);
  }

  // con trỏ "SIMI" + vòng sáng khi bấm – người dùng nhìn theo được SIMI đang làm gì
  function cursor(x, y, kind) {
    let c = document.getElementById('__simi_cursor');
    if (!c) {
      c = document.createElement('div'); c.id = '__simi_cursor';
      c.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transition:transform .32s cubic-bezier(.3,.7,.3,1)';
      c.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" style="filter:drop-shadow(0 2px 3px rgba(0,0,0,.35))"><path d="M3 2l16 9-7 1.6L9 20z" fill="#2b6fe3" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg><span style="position:absolute;left:17px;top:19px;background:#2b6fe3;color:#fff;font:600 11px/1 system-ui,sans-serif;padding:3px 7px;border-radius:999px;white-space:nowrap">SIMI</span>';
      document.documentElement.appendChild(c);
      c.style.transform = 'translate(' + (innerWidth / 2) + 'px,' + (innerHeight / 2) + 'px)';
    }
    requestAnimationFrame(() => { c.style.transform = 'translate(' + (x - 3) + 'px,' + (y - 2) + 'px)'; });
    if (kind === 'click') {
      const r = document.createElement('div');
      r.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;left:' + (x - 16) + 'px;top:' + (y - 16) + 'px;width:32px;height:32px;border-radius:50%;border:2px solid #2b6fe3;background:rgba(43,111,227,.15);transition:transform .45s ease-out,opacity .45s ease-out;transform:scale(.4)';
      document.documentElement.appendChild(r);
      setTimeout(() => { r.style.transform = 'scale(1.6)'; r.style.opacity = '0'; }, 330);
      setTimeout(() => r.remove(), 900);
    }
    clearTimeout(globalThis.__simiCursorT); globalThis.__simiCursorT = setTimeout(() => { const n = document.getElementById('__simi_cursor'); if (n) n.remove(); }, 8000);
    return true;
  }

  // trích thẻ sản phẩm trên trang danh sách thành bảng có cấu trúc (tên / giá / đã bán / link),
  // để model không phải tự ghép số liệu từ văn bản phẳng. Tự cuộn vài nhịp để trang tải thêm thẻ.
  async function extractCards(limit = 60) {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    // giá: ¥299 · ₫399.000 (Shopee để ký hiệu trước) · 399.000đ · 1,299元 · 850000 VND
    const priceRe = /([¥₫]\s*\d[\d.,]*|\d{1,3}([.,]\d{3})+\s*(₫|đ|元|VND)|\d{2,}\s*(₫|đ|元|VND))/;
    // đã bán: "Đã bán 1,2k" · "已售 1万+" · "月销 500" · Taobao để số trước: "1000+人付款" / "3万+人收货"
    const soldRe = /((đã bán|sold|已售|月销)\s*[:：]?\s*[\d.,]+\s*[kK万]?\+?|[\d.,]+\s*[kK万]?\+?\s*(人付款|人收货|人已买))/i;
    const cards = new Map();
    const collect = () => {
      for (const a of document.querySelectorAll('a[href]')) {
        if (cards.size >= limit) return;
        if (a.closest('nav,header,footer,[role=navigation]')) continue;
        const href = tidyUrl(a.getAttribute('href'));
        if (!href || href === location.href || cards.has(href)) continue;
        // leo lên tối đa 6 cấp để tìm "thẻ" chứa cả tên + giá, nhưng không leo quá to (tránh nuốt cả lưới)
        // xét chính link trước (Taobao hay bọc cả thẻ trong 1 thẻ a), rồi leo tối đa 6 cấp tìm "thẻ" chứa tên + giá,
        // không leo quá to (tránh nuốt cả lưới sản phẩm)
        let el = a; let card = null;
        for (let i = 0; i < 7 && el; i++) {
          const t = el.innerText || '';
          if (t.length > 800) break;
          if (priceRe.test(t)) { card = el; break; }
          el = el.parentElement;
        }
        if (!card) continue;
        const lines = (card.innerText || '').split('\n').map((s) => s.trim()).filter(Boolean);
        const text = lines.join(' | ');
        const title = lines.filter((l) => !priceRe.test(l) && !soldRe.test(l)).sort((x, y) => y.length - x.length)[0] || clean(a.innerText, 110);
        if (!title || title.length < 6) continue;
        cards.set(href, {
          title: clean(title, 110),
          price: (text.match(priceRe) || [])[0] || '',
          sold: ((text.match(soldRe) || [])[0] || '').replace(/\s+/g, ' '),
          url: href,
        });
      }
    };
    const box = document.scrollingElement || document.documentElement;
    const start = box.scrollTop;
    collect();
    for (let i = 0; i < 3 && cards.size < limit; i++) {
      box.scrollTop = box.scrollTop + innerHeight * 0.9;
      window.dispatchEvent(new Event('scroll'));
      await sleep(450); collect();
    }
    box.scrollTop = start;
    if (!cards.size) return 'Không nhận diện được thẻ sản phẩm nào trên trang này (trang có thể không phải danh sách sản phẩm, hoặc giá hiển thị dạng ảnh). Dùng page_read {all:true} để đọc toàn trang.' + (captcha() ? '\n⚠ Trang đang hiện captcha.' : '');
    const rows = [...cards.values()].map((c, i) => '| ' + (i + 1) + ' | ' + c.title.replace(/\|/g, '/') + ' | ' + c.price + ' | ' + c.sold + ' | ' + c.url + ' |');
    return 'Trang: ' + document.title + '\nURL: ' + location.href + '\nNhận diện được ' + cards.size + ' thẻ sản phẩm:\n\n| # | Tên | Giá | Đã bán | Link |\n|---|---|---|---|---|\n' + rows.join('\n')
      + '\n\nChọn mẫu đại diện theo phân tầng (mỗi loại 2–3 mẫu: bán chạy, giá thấp, thương hiệu khác nhau) rồi dùng read_url mở trang chi tiết lấy thông số thật.'
      + (captcha() ? '\n⚠ Trang đang hiện captcha.' : '');
  }

  globalThis.__simiPage = { v: 7, snapshot, context, read, readAll, extractCards, locate, jsClick, fill, focusRef, submitFrom, setOption, scroll, findText, cursor, captcha };
})();
