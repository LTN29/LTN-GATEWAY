/* global chrome */
const $ = (s) => document.querySelector(s);
const file = self.SIMI_CONFIG || {};
$('#src').textContent = file.key ? 'Đã có cấu hình từ bộ cài SIMI trên máy này.' : 'Chưa thấy cấu hình từ bộ cài SIMI – nhập key ở trên, hoặc chạy «Cập nhật SIMI» trong Văn Phòng AI.';
chrome.storage.local.get(['simiConfig', 'simiSettings']).then(({ simiConfig = {}, simiSettings = {} }) => {
  $('#gateway').value = simiConfig.gateway || file.gateway || 'https://ai.simi.vn/v1';
  $('#key').value = simiConfig.key || '';
  $('#autoAllow').checked = simiSettings.autoAllow !== false;
  $('#showOnline').checked = simiSettings.showOnline !== false;
  $('#syncVP').checked = simiSettings.syncVP !== false;
});
$('#save').addEventListener('click', async () => {
  const msg = $('#msg'); msg.className = ''; msg.textContent = 'Đang kiểm tra…';
  let gateway = $('#gateway').value.trim().replace(/\/+$/, '') || 'https://ai.simi.vn/v1';
  if (!/\/v1$/.test(gateway)) gateway += '/v1';
  const key = $('#key').value.trim();
  await chrome.storage.local.set({ simiConfig: { gateway, key, clientId: file.clientId || '' }, simiSettings: { autoAllow: $('#autoAllow').checked, showOnline: $('#showOnline').checked, syncVP: $('#syncVP').checked } });
  try {
    const useKey = key || file.key;
    if (!useKey) throw new Error('chưa có key');
    const r = await fetch(gateway + '/models', { headers: { authorization: 'Bearer ' + useKey, ...(file.clientId ? { 'x-ltn-client-id': file.clientId } : {}) } });
    if (!r.ok) throw new Error(r.status === 401 ? 'key không hợp lệ' : 'HTTP ' + r.status);
    const n = ((await r.json()).data || []).length;
    msg.className = 'ok'; msg.textContent = 'Đã lưu · kết nối được, có ' + n + ' model.';
  } catch (e) { msg.className = 'bad'; msg.textContent = 'Đã lưu nhưng chưa kết nối được: ' + e.message; }
});
