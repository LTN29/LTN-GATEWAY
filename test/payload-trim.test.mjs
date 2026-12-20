// Đợt 1 tối ưu tốc độ: nhóm công cụ theo việc + gọn lịch sử, giữ phần đầu request ổn định cho bộ nhớ đệm ngữ cảnh.
import test from "node:test";
import assert from "node:assert/strict";
import { TOOL_GROUPS_HINT, clipText, currentTurnStart, selectToolGroups, trimHistory } from "../src/payload-trim.mjs";

const fn = (name) => ({ type: "function", name, parameters: { type: "object" } });
const ns = (name, n) => ({ type: "namespace", name, description: `Tools in the ${name} namespace.`, tools: Array.from({ length: n }, (_, i) => fn(`t${i}`)) });
const user = (text, extra = []) => ({ type: "message", role: "user", content: [{ type: "input_text", text }, ...extra] });
const env = () => ({ type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>\n<cwd>C:\\x</cwd>\n</environment_context>" }] });
const img = (s) => ({ type: "input_image", image_url: `data:image/png;base64,${s.repeat(50)}` });
const TOOLS = () => [fn("shell_command"), { type: "web_search" }, ns("mcp__simi_browser", 19), ns("mcp__playwright", 21), ns("mcp__camofox", 18),
  ns("mcp__vp_browser", 10), ns("mcp__vp_computer", 8), ns("mcp__node_repl", 2), ns("mcp__github", 60), ns("mcp__codex_apps", 36)];
const names = (p) => p.tools.map((t) => t.name || t.type);
const count = (p) => p.tools.reduce((n, t) => n + (t.type === "namespace" ? t.tools.length : 1), 0);

test("câu chào: chỉ gửi công cụ gốc + SIMI (dưới 40), có ghi chú nhóm đang ẩn", () => {
  const { payload, stats } = selectToolGroups({ tools: TOOLS(), input: [env(), user("alo")] });
  assert.ok(count(payload) < 40, `còn ${count(payload)} công cụ`);
  assert.deepEqual(names(payload), ["shell_command", "web_search", "mcp__simi_browser", "mcp__node_repl", "simi_enable_tools"]);
  assert.equal(stats.toolsBefore, 176);
  assert.deepEqual(stats.hidden, ["điều khiển trình duyệt", "điều khiển máy tính", "GitHub", "ứng dụng kết nối (Gmail, Drive, Lịch…)"]);
  assert.deepEqual(payload.input, [env(), user("alo")], "không chèn gì vào tin nhắn (giữ bộ nhớ đệm của các lượt trước)");
  assert.match(TOOL_GROUPS_HINT, /simi_enable_tools/);
  assert.doesNotMatch(TOOL_GROUPS_HINT, /lượt sau sẽ có/, "không bảo người dùng chờ lượt sau");
});

test("nhóm ẩn bật được NGAY TRONG LƯỢT: model gọi simi_enable_tools → bước sau có công cụ + kết quả nói rõ đã bật", () => {
  const conv = "conv-enable-0001";
  const first = selectToolGroups({ tools: TOOLS(), input: [user("xem đơn mới trong trang quản trị")] }, { conversation: conv });
  const def = first.payload.tools.find((t) => t.name === "simi_enable_tools");
  assert.ok(def, "có công cụ bật nhóm");
  assert.deepEqual(def.parameters.properties.groups.items.enum, ["browser", "computer", "github", "apps"]);
  assert.ok(!names(first.payload).includes("mcp__vp_browser"));
  // Codex không biết simi_enable_tools → trả "unsupported call" rồi gửi tiếp bước sau của cùng lượt
  const input = [user("xem đơn mới trong trang quản trị"),
    { type: "function_call", name: "simi_enable_tools", arguments: JSON.stringify({ groups: ["browser"] }), call_id: "e1" },
    { type: "function_call_output", call_id: "e1", output: "unsupported call: simi_enable_tools" }];
  const second = selectToolGroups({ tools: TOOLS(), input }, { conversation: conv });
  assert.ok(names(second.payload).includes("mcp__vp_browser") && names(second.payload).includes("mcp__playwright"));
  assert.deepEqual(second.stats.enabledInTurn, ["browser"]);
  const out = second.payload.input.find((x) => x.type === "function_call_output");
  assert.match(out.output, /^Đã bật nhóm công cụ: browser/);
  assert.match(out.output, /Gọi ngay công cụ cần dùng trong lượt này/);
  assert.ok(!names(second.payload).includes("mcp__github"), "chỉ bật nhóm được xin");
  // nhóm không có → nói rõ, không bịa
  const bad = selectToolGroups({ tools: TOOLS(), input: [user("x"), { type: "function_call", name: "simi_enable_tools", arguments: "{\"groups\":[\"khong-co\"]}", call_id: "e2" }, { type: "function_call_output", call_id: "e2", output: "unsupported call: simi_enable_tools" }] });
  assert.match(bad.payload.input[2].output, /Không có nhóm: khong-co/);
  // tắt bằng biến môi trường → như cũ
  const off = selectToolGroups({ tools: TOOLS(), input: [user("alo")] }, { enableInTurn: false });
  assert.ok(!names(off.payload).includes("simi_enable_tools"));
});

test("công cụ không phải trình duyệt trong vp_browser (document_create, design_render) luôn có, kể cả khi nhóm trình duyệt ẩn", () => {
  const vp = { type: "namespace", name: "mcp__vp_browser", description: "Trình duyệt SIMI", tools: ["browser_open", "browser_act", "document_create", "design_render"].map((n) => ({ type: "function", name: n, description: n, parameters: { type: "object" } })) };
  const { payload } = selectToolGroups({ tools: [{ type: "function", name: "shell_command" }, vp], input: [user("soạn hợp đồng rồi lưu file Word")] });
  const kept = payload.tools.find((t) => t.name === "mcp__vp_browser");
  assert.deepEqual(kept.tools.map((t) => t.name), ["document_create", "design_render"]);
  const def = payload.tools.find((t) => t.name === "simi_enable_tools");
  assert.match(def.description, /browser_open, browser_act/, "mô tả liệt kê công cụ đang ẩn của nhóm");
});

test("nhóm đã bật trong 1 hội thoại giữ bật ở các lượt sau (không bật / tắt qua lại làm mất bộ nhớ đệm)", () => {
  const conv = "conv-sticky-0001";
  const t1 = selectToolGroups({ tools: TOOLS(), input: [user("Vào shopee xem giá")] }, { conversation: conv }).payload;
  assert.ok(names(t1).includes("mcp__playwright"));
  const t2 = selectToolGroups({ tools: TOOLS(), input: [user("Vào shopee xem giá"), user("cảm ơn em")] }, { conversation: conv }).payload;
  assert.deepEqual(names(t2), names(t1), "lượt sau vẫn đủ nhóm trình duyệt");
  const other = selectToolGroups({ tools: TOOLS(), input: [user("cảm ơn em")] }, { conversation: "conv-sticky-0002" }).payload;
  assert.ok(!names(other).includes("mcp__playwright"), "hội thoại khác không bị ảnh hưởng");
});

test("việc cần trình duyệt / GitHub / Gmail → gửi đúng nhóm đó", () => {
  const web = selectToolGroups({ tools: TOOLS(), input: [user("Vào shopee tìm giá nồi chiên giúp anh")] }).payload;
  assert.ok(names(web).includes("mcp__playwright") && names(web).includes("mcp__vp_browser"));
  assert.ok(!names(web).includes("mcp__github"));
  assert.ok(names(selectToolGroups({ tools: TOOLS(), input: [user("Tạo pull request trên GitHub")] }).payload).includes("mcp__github"));
  assert.ok(names(selectToolGroups({ tools: TOOLS(), input: [user("Đọc email mới trong Gmail")] }).payload).includes("mcp__codex_apps"));
  // AI vừa hỏi xin dùng trình duyệt, người dùng trả lời "ok"
  const ok = selectToolGroups({ tools: TOOLS(), input: [user("tóm tắt bài này"), { type: "message", role: "assistant", content: [{ type: "output_text", text: "Em cần mở trình duyệt để đọc trang, anh cho phép không?" }] }, user("ok")] }).payload;
  assert.ok(names(ok).includes("mcp__playwright"));
});

test("đang làm dở bằng Playwright: giữ Playwright cả khi tin mới không nhắc, không kèm công cụ thay thế cùng nhóm", () => {
  const input = [user("đăng bài lên sapo"), { type: "function_call", namespace: "mcp__playwright", name: "t1", arguments: "{}", call_id: "c1" },
    { type: "function_call_output", call_id: "c1", output: "ok" }, user("làm tiếp đi")];
  const { payload } = selectToolGroups({ tools: TOOLS(), input });
  assert.ok(names(payload).includes("mcp__playwright"));
  assert.ok(!names(payload).includes("mcp__camofox") && !names(payload).includes("mcp__vp_browser"));
  // tool_choice chỉ đích danh 1 công cụ → luôn có
  const forced = selectToolGroups({ tools: TOOLS(), input: [user("alo")], tool_choice: { type: "function", namespace: "mcp__github", name: "t0" } }).payload;
  assert.ok(names(forced).includes("mcp__github"));
});

test("request không có nhóm (Chat / extension) giữ nguyên", () => {
  const p = { tools: [fn("a"), fn("b")], input: "hi" };
  assert.equal(selectToolGroups(p).payload, p);
});

test("cắt kết quả công cụ dài: giữ đầu + đuôi + dòng báo lỗi, có dấu cắt", () => {
  const body = "ĐẦU\n" + "dòng thường\n".repeat(3000) + "Error: không kết nối được cơ sở dữ liệu\n" + "dòng thường\n".repeat(3000) + "CUỐI";
  const c = clipText(body, 4000);
  assert.ok(c.length < 5000);
  assert.match(c, /^ĐẦU/); assert.match(c, /CUỐI$/);
  assert.match(c, /Gateway đã lược bỏ \d+ ký tự/);
  assert.match(c, /Error: không kết nối được cơ sở dữ liệu/);
  assert.equal(clipText("ngắn", 4000), "ngắn");
});

function conversation(steps) {
  const input = [env(), user("Lượt cũ", [img("U")]), { type: "reasoning", encrypted_content: "x".repeat(500) },
    { type: "function_call", name: "shell_command", arguments: "{}", call_id: "o1" },
    { type: "function_call_output", call_id: "o1", output: "cũ ".repeat(5000) },
    { type: "function_call", namespace: "mcp__playwright", name: "t1", arguments: "{}", call_id: "o2" },
    { type: "function_call_output", call_id: "o2", output: [{ type: "input_text", text: "Screenshot" }, img("O")] },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "Xong lượt cũ" }] },
    user("Lượt mới: so sánh giá", [img("N")])];
  for (let i = 0; i < steps; i++) {
    input.push({ type: "reasoning", encrypted_content: `r${i}` }, { type: "function_call", namespace: "mcp__playwright", name: "t2", arguments: "{}", call_id: `n${i}` });
    input.push(i % 2 ? { type: "function_call_output", call_id: `n${i}`, output: [{ type: "input_text", text: "Screenshot" }, img(`S${i}`)] }
      : { type: "function_call_output", call_id: `n${i}`, output: `trang ${i} `.repeat(6000) });
  }
  return { tools: TOOLS(), input };
}

test("gọn lịch sử: ảnh / suy luận lượt cũ bỏ, kết quả dài cắt, ảnh người dùng gửi lượt này giữ nguyên", () => {
  const p = conversation(4);
  const { payload, stats } = trimHistory(p);
  const json = JSON.stringify(payload.input);
  assert.equal(stats.droppedReasoning, 1, "chỉ bỏ suy luận của lượt cũ");
  assert.equal(stats.droppedOldToolImages, 1);
  assert.match(json, /Ảnh chụp ở lượt trước/);
  assert.ok(json.includes("N".repeat(50)), "ảnh người dùng gửi ở lượt hiện tại giữ nguyên");
  assert.ok(json.includes("U".repeat(50)), "ảnh người dùng gửi ở lượt cũ (trong 3 ảnh gần nhất) giữ");
  assert.ok(json.includes("S3".repeat(50)), "ảnh chụp mới nhất của lượt này giữ");
  assert.ok(!json.includes("S1".repeat(50)), "ảnh chụp cũ hơn trong lượt bỏ");
  const old = payload.input.find((x) => x.call_id === "o1" && x.type === "function_call_output").output;
  assert.ok(old.length < 5000, "kết quả lượt cũ ≤ 4.000 ký tự");
  assert.ok(JSON.stringify(p.input).includes("O".repeat(50)), "không sửa request gốc");
});

test("bộ nhớ đệm: bước sau trong cùng lượt giữ nguyên từng byte phần đầu (trừ mục ngay cuối request trước)", () => {
  const a = trimHistory(conversation(4)).payload.input;
  const b = trimHistory(conversation(5)).payload.input;
  // mọi mục của lượt cũ + đầu lượt mới giống hệt
  const start = currentTurnStart(a);
  for (let i = 0; i <= start; i++) assert.deepEqual(b[i], a[i], `mục ${i} đổi giữa 2 bước`);
  // khác nhau chỉ từ khoảng 2 kết quả công cụ cuối của request trước trở đi
  let firstDiff = a.findIndex((x, i) => JSON.stringify(x) !== JSON.stringify(b[i]));
  assert.ok(firstDiff >= a.length - 4, `khác từ mục ${firstDiff}/${a.length}`);
  // bộ công cụ giống hệt giữa 2 bước
  assert.deepEqual(selectToolGroups(conversation(4)).payload.tools, selectToolGroups(conversation(5)).payload.tools);
});

test("nhóm MCP người dùng tự đặt tên lạ không làm hỏng request; tin Codex tự chèn (<skill>…) không bị coi là tin người dùng", () => {
  const tools = [fn("shell_command"), ns("mcp__erp(noi.bo)", 9)];
  const hidden = selectToolGroups({ tools, input: [user("alo")] });
  assert.equal(hidden.stats.hidden.length, 1);
  const shown = selectToolGroups({ tools, input: [user("tra ERP noi bo giúp anh")] });
  assert.equal(shown.stats.hidden.length, 0);
  const input = [user("Làm báo cáo tháng 10"), { type: "message", role: "user", content: [{ type: "input_text", text: "<skill>\n<name>simi-tai-lieu</name>\n</skill>" }] }];
  assert.equal(currentTurnStart(input), 0);
});

test("\"lịch sử đơn hàng\" không kéo theo nhóm ứng dụng (Lịch / Gmail…)", () => {
  const { payload } = selectToolGroups({ tools: TOOLS(), input: [user("Xem lịch sử đơn hàng tháng này")] });
  assert.ok(!names(payload).includes("mcp__codex_apps"));
  assert.ok(names(selectToolGroups({ tools: TOOLS(), input: [user("Xem lịch họp tuần này")] }).payload).includes("mcp__codex_apps"));
});

// ---------- trần byte cứng (GATEWAY_PAYLOAD_BUDGET_BYTES, mặc định 500 KB) ----------
import { enforceByteBudget } from "../src/payload-trim.mjs";

function bigTurn(steps, { conv = "" } = {}) {
  const input = [env(), user("Lượt cũ", [img("U".repeat(40))]),
    { type: "function_call", name: "shell_command", arguments: "{}", call_id: "o1" }, { type: "function_call_output", call_id: "o1", output: "cũ ".repeat(3000) },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "xong" }] }, user("Lượt mới: đăng bài lên Sapo")];
  for (let i = 0; i < steps; i++) {
    input.push({ type: "function_call", namespace: "mcp__playwright", name: "t2", arguments: "{}", call_id: `n${i}` });
    input.push(i % 3 === 2
      ? { type: "function_call_output", call_id: `n${i}`, output: [{ type: "input_text", text: "Screenshot" }, img(`S${i}`.repeat(400))] }
      : { type: "function_call_output", call_id: `n${i}`, output: `cây trang ${i} `.repeat(4000) });
  }
  return { tools: TOOLS(), input, prompt_cache_key: conv };
}
const len = (o) => (typeof o === "string" ? o.length : JSON.stringify(o).length);

test("trần byte (phần chữ): dưới trần giữ nguyên; vượt trần thì cắt theo mức nhưng KHÔNG cắt kết quả mới nhất dưới 12.000 ký tự, không bỏ thêm ảnh", () => {
  const small = { tools: [], input: [user("alo")] };
  assert.equal(enforceByteBudget(small, 500_000).payload, small);
  const p = bigTurn(9);
  const { payload, stats } = enforceByteBudget(p, 150_000);
  assert.ok(stats.level >= 1 && stats.bytesAfter < stats.bytesBefore, JSON.stringify(stats));
  const outs = payload.input.filter((x) => x.type === "function_call_output");
  const newest = outs.at(-1);
  assert.ok(len(newest.output) > 10000, `kết quả mới nhất còn ${len(newest.output)} ký tự`);
  const json = JSON.stringify(payload.input);
  assert.ok(json.includes("S8".repeat(400)), "ảnh chụp mới nhất vẫn giữ");
  assert.equal((json.match(/input_image/g) || []).length, (JSON.stringify(p.input).match(/input_image/g) || []).length, "không bỏ thêm ảnh");
  // ảnh lớn không làm vượt trần (trần tính phần chữ)
  const pics = { tools: [], input: [user("so sánh 2 ảnh", [img("A".repeat(20000)), img("B".repeat(20000))])] };
  assert.equal(enforceByteBudget(pics, 50_000).stats.level, 0);
});

test("trần byte: mức cắt chỉ tăng trong 1 hội thoại → 2 bước liên tiếp giữ nguyên phần đầu (bộ nhớ đệm)", () => {
  const conv = "conv-budget-0001";
  const a = enforceByteBudget(bigTurn(9, { conv }), 150_000, { conversation: conv });
  const b = enforceByteBudget(bigTurn(10, { conv }), 150_000, { conversation: conv });
  assert.ok(b.stats.level >= a.stats.level);
  for (let i = 0; i < a.payload.input.length - 3; i++) assert.deepEqual(b.payload.input[i], a.payload.input[i], `mục ${i} đổi giữa 2 bước`);
  // payload nhỏ lại (vd sau khi Codex tóm) vẫn giữ mức cũ của hội thoại, không bật tắt qua lại
  const c = enforceByteBudget(bigTurn(3, { conv }), 150_000, { conversation: conv });
  assert.equal(c.stats.level, b.stats.level);
});

test("trần byte: hết mức vẫn vượt thì chịu vượt (không cắt kết quả mới nhất dưới sàn)", () => {
  const p = { tools: [], input: [user("đọc trang"), { type: "function_call", name: "x", arguments: "{}", call_id: "a" }, { type: "function_call_output", call_id: "a", output: "y".repeat(50000) }] };
  const { payload, stats } = enforceByteBudget(p, 1000);
  assert.equal(stats.overBudget, true);
  assert.ok(payload.input[2].output.length > 10000, "giữ ~12.000 ký tự (đầu + đuôi + dấu cắt)");
});
