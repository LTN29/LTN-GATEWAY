// SIMI cho Chrome – chạy nền: bấm biểu tượng (hoặc Alt+S) mở khung SIMI bên cạnh; giữ cầu nối cũ cho Codex đọc tab;
// tự nạp lại khi bộ cập nhật SIMI chép bản mới vào thư mục extension.
try { importScripts('bridge-config.js'); } catch { /* máy chưa có cầu nối – vẫn dùng khung chat bình thường */ }

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// ---------- tự cập nhật: bộ cập nhật SIMI ghi đè file → đọc version trên đĩa, khác bản đang chạy thì nạp lại ----------
async function checkUpdate() {
  try {
    const r = await fetch(chrome.runtime.getURL('manifest.json') + '?t=' + Date.now(), { cache: 'no-store' });
    const disk = (await r.json()).version;
    if (disk && disk !== chrome.runtime.getManifest().version) chrome.runtime.reload();
  } catch { /* đọc lỗi: thử lại lần sau */ }
}

// ---------- cầu nối cũ: Codex hỏi "tab đang xem là gì" qua ltn-browser-bridge (127.0.0.1:20130) ----------
const BRIDGE_URL = 'http://127.0.0.1:20130';
async function getToken() {
  const result = await chrome.storage.local.get(['bridgeToken']);
  return String(result.bridgeToken || self.SIMI_BRIDGE_TOKEN || '').trim();
}
async function bridgeFetch(path, options = {}) {
  const token = await getToken();
  if (!token) throw new Error('Chưa cấu hình Browser Bridge token.');
  return fetch(BRIDGE_URL + path, { ...options, headers: { ...(options.headers || {}), authorization: 'Bearer ' + token } });
}
async function captureActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id || !/^https?:\/\//i.test(String(tab.url || ''))) throw new Error('Tab hiện tại không phải trang HTTP/HTTPS.');
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => ({ url: location.href, title: document.title, text: document.body?.innerText || document.documentElement?.innerText || '', selectedText: window.getSelection?.()?.toString?.() || '' }),
  });
  return { requestId: null, ...result.result, capturedAt: new Date().toISOString() };
}
async function pollOnce() {
  if (!(await getToken())) return { pending: false };
  const response = await bridgeFetch('/v1/bridge/poll');
  if (!response.ok) throw new Error('Bridge poll thất bại: HTTP ' + response.status);
  const payload = await response.json();
  if (!payload.pending?.requestId) return { pending: false };
  const page = await captureActiveTab();
  page.requestId = payload.pending.requestId;
  const sent = await bridgeFetch('/v1/bridge/page', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(page) });
  if (!sent.ok) throw new Error('Bridge gửi tab thất bại: HTTP ' + sent.status);
  await chrome.storage.local.set({ lastStatus: 'Đã gửi tab hiện tại tới Gateway.', lastAt: Date.now() });
  return { pending: true };
}
async function safePoll() {
  try { await pollOnce(); } catch (error) {
    // cầu nối chưa chạy là bình thường (chỉ chạy khi Codex cần) – không ghi lỗi
    if (!/Failed to fetch/i.test(error?.message || '')) await chrome.storage.local.set({ lastStatus: error?.message || 'Browser bridge thất bại.', lastAt: Date.now() });
  }
}

function schedule() {
  chrome.alarms.create('simi-browser-bridge-poll', { periodInMinutes: 0.5 });
  chrome.alarms.create('simi-self-update', { periodInMinutes: 5 }); // bộ cập nhật SIMI vừa tải bản mới → tối đa 5 phút là chạy bản mới
}
chrome.runtime.onInstalled.addListener((d) => {
  schedule();
  if (d.reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
});
chrome.runtime.onStartup.addListener(() => { schedule(); checkUpdate(); });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'simi-browser-bridge-poll') safePoll();
  if (alarm.name === 'simi-self-update') checkUpdate();
});
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'poll-now') return false;
  safePoll().then(() => sendResponse({ ok: true })).catch((error) => sendResponse({ ok: false, error: error?.message || 'Bridge thất bại.' }));
  return true;
});
