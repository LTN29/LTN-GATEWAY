// Trợ thủ Excel / Word / PowerPoint (scripts/simi_office.py) cho skill simi-tai-lieu: AI tự làm Dashboard có công thức,
// danh sách chọn, biểu đồ bằng Python SIMI rồi kiểm tra – bắt được tham chiếu sai, hàm sai, ô lỗi sau khi tính lại,
// so với số mong đợi; báo trước những thứ openpyxl làm mất; luôn lưu file mới, không ghi đè.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const tool = fileURLToPath(new URL("../scripts/simi_office.py", import.meta.url));
const scripts = fileURLToPath(new URL("../scripts/", import.meta.url));
const python = [process.env.LTN_PYTHON_PATH, "python3", "python"].filter(Boolean).find((p) => {
  try { execFileSync(p, ["-c", "import openpyxl"], { stdio: "ignore" }); return true; } catch { return false; }
});
const hasLibreOffice = ["soffice", "libreoffice"].some((p) => spawnSync(p, ["--version"], { stdio: "ignore" }).status === 0);
const skip = !python && "máy chạy test chưa có Python + openpyxl";

function py(code, cwd) {
  const file = join(cwd, `s${Math.random().toString(36).slice(2)}.py`);
  writeFileSync(file, `import sys\nsys.path.insert(0, ${JSON.stringify(scripts)})\n${code}`);
  return execFileSync(python, [file], { cwd, encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8" } }).trim();
}
function office(args, env = {}) {
  const r = spawnSync(python, [tool, ...args], { encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8", ...env } });
  return { code: r.status, out: JSON.parse(r.stdout || "{}"), stderr: r.stderr };
}

const SAMPLE = `
import openpyxl, datetime
wb = openpyxl.Workbook(); ws = wb.active; ws.title = "Sheet1"; ws["A1"] = "cũ"
d = wb.create_sheet("GMV MAX"); d["A1"] = "BÁO CÁO GMV MAX"
d.append([]); d.append(["Ngày", "Chiến dịch", "Chi phí (₫)", "GMV (₫)", "Đơn hàng"])
rows = [(1, "Nồi chiên", 100000, 500000, 5), (1, "Quạt", 50000, 120000, 2), (2, "Nồi chiên", 200000, 900000, 9), (3, "Máy hút bụi", 80000, 0, 0)]
for day, camp, cost, gmv, orders in rows:
    d.append([datetime.datetime(2026, 11, day), camp, cost, gmv, orders])
other = wb.create_sheet("Ghi chú"); other["A1"] = "=SUM(Sheet1!A2:A3)"; other["A2"] = "='Sheet1'!A1"
wb.save("goc.xlsx")
`;

test("Dashboard bằng trợ thủ: đổi tên sheet sửa cả tham chiếu, danh sách chọn, SUMIFS theo ô lọc, lưu file mới, check đạt", { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), "simi-office-"));
  py(SAMPLE, dir);
  const before = readFileSync(join(dir, "goc.xlsx"));
  const inspect = office(["inspect", join(dir, "goc.xlsx")]);
  assert.equal(inspect.code, 0);
  const g = inspect.out.sheets.find((s) => s.name === "GMV MAX").table_guess;
  assert.equal(g.header_row, 3);
  assert.deepEqual(g.columns, { "Ngày": "A", "Chiến dịch": "B", "Chi phí (₫)": "C", "GMV (₫)": "D", "Đơn hàng": "E" });
  assert.equal(g.types["Ngày"], "date");
  assert.deepEqual(inspect.out.will_drop_if_saved_with_openpyxl, []);

  const out = py(`
import openpyxl
from openpyxl.chart import BarChart, Reference
from simi_office import crit, read_table, add_list_filter, rename_sheet, save_new, FMT
wb = openpyxl.load_workbook("goc.xlsx"); data = wb["GMV MAX"]; t = read_table(data); c = t["columns"]
R = lambda n: f"'GMV MAX'!\${c[n]}\${t['first_row']}:\${c[n]}\${t['last_row'] + 2000}"
ws = rename_sheet(wb, "Sheet1", "Dashboard tổng quan"); ws.delete_rows(1, ws.max_row)
add_list_filter(wb, ws, "C4", sorted({data[f"B{r}"].value for r in range(t["first_row"], t["last_row"] + 1)}))
F = f"{R('Chiến dịch')},{crit('$C$4')}"
ws["B9"] = f"=SUMIFS({R('Chi phí (₫)')},{F})"; ws["C9"] = f"=SUMIFS({R('GMV (₫)')},{F})"
ws["D9"] = "=IFERROR(C9/B9,0)"; ws["D9"].number_format = FMT["x"]
ws["E9"] = "=MAXIFS(" + R('GMV (₫)') + "," + F + ")"
for i, name in enumerate(["Nồi chiên", "Quạt"]):
    ws.cell(12 + i, 2, name); ws.cell(12 + i, 3, f"=SUMIFS({R('GMV (₫)')},{R('Chiến dịch')},B{12 + i})")
ch = BarChart(); ch.add_data(Reference(ws, min_col=3, min_row=12, max_row=13)); ch.set_categories(Reference(ws, min_col=2, min_row=12, max_row=13)); ws.add_chart(ch, "F2")
print(save_new(wb, "goc.xlsx", suffix="-dashboard"))
print(save_new(wb, "goc.xlsx", suffix="-dashboard"))
`, dir).split("\n");
  assert.match(out[0], /goc-dashboard\.xlsx$/);
  assert.match(out[1], /goc-dashboard \(2\)\.xlsx$/, "không ghi đè file đã có");
  assert.deepEqual(readFileSync(join(dir, "goc.xlsx")), before, "file gốc giữ nguyên");

  const formulas = JSON.parse(py(`
import openpyxl, json
wb = openpyxl.load_workbook("goc-dashboard.xlsx"); n = wb["Ghi chú"]; d = wb["Dashboard tổng quan"]
print(json.dumps({"a1": n["A1"].value, "a2": n["A2"].value, "e9": d["E9"].value, "c4": d["C4"].value, "sheets": wb.sheetnames,
  "hidden": wb["DanhSach"].sheet_state, "dv": [str(v.formula1) for v in d.data_validations.dataValidation],
  "calc": bool(wb.calculation.fullCalcOnLoad)}, ensure_ascii=False))
`, dir));
  assert.equal(formulas.a1, "=SUM('Dashboard tổng quan'!A2:A3)");
  assert.equal(formulas.a2, "='Dashboard tổng quan'!A1");
  assert.match(formulas.e9, /^=_xlfn\.MAXIFS\(/, "save_new thêm _xlfn. cho hàm mới");
  assert.equal(formulas.c4, "Tất cả");
  assert.equal(formulas.hidden, "hidden");
  assert.deepEqual(formulas.dv, ["='DanhSach'!$A$2:$A$5"]);
  assert.equal(formulas.calc, true, "Excel tự tính lại khi mở");

  const check = office(["check", join(dir, "goc-dashboard.xlsx"), "--expect", "'Dashboard tổng quan'!B9=430000", "--expect", "'Dashboard tổng quan'!C9=1.520.000",
    "--show", "'Dashboard tổng quan'!B9:D9"], hasLibreOffice ? {} : { SIMI_OFFICE_RECALC: "none" });
  assert.equal(check.out.charts, 1);
  if (hasLibreOffice) {
    assert.equal(check.code, 0, JSON.stringify(check.out.errors));
    assert.equal(check.out.recalc, "libreoffice");
    assert.deepEqual(check.out.expect.map((e) => e.pass), [true, true]);
    assert.deepEqual(check.out.show["'Dashboard tổng quan'!B9:D9"][0].slice(0, 2), [430000, 1520000]);
  } else {
    assert.equal(check.out.recalc, "none");
    assert.equal(check.out.expect[0].pass, null);
  }
});

test("check bắt lỗi: sheet không có, hàm sai / thiếu _xlfn. / mảng tràn, ngoặc, danh sách chọn và biểu đồ trỏ sai, ô #DIV/0! sau khi tính", { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), "simi-office-bad-"));
  py(`
import openpyxl
from openpyxl.chart import BarChart, Reference
from openpyxl.worksheet.datavalidation import DataValidation
wb = openpyxl.Workbook(); ws = wb.active; ws.title = "Dash"
ws["A1"], ws["A2"] = 1, 0
ws["B1"] = "=SUM(Data!A1:A3)"
ws["B2"] = "=VLOOKUPP(1,A1:A2,1,0)"
ws["B3"] = "=XLOOKUP(1,A1:A2,A1:A2)"
ws["B4"] = "=_xlfn._xlws.FILTER(A1:A2,A1:A2>0)"
ws["B5"] = "=SUM(A1:A2"
ws["B6"] = "=A1/A2"
ws["B7"] = '=IF(A1="(chữ trong ngoặc",1,0)'
dv = DataValidation(type="list", formula1="='Không có'!$A$1:$A$3"); ws.add_data_validation(dv); dv.add("C1")
ch = BarChart(); ch.add_data(Reference(ws, min_col=1, min_row=1, max_row=2)); ws.add_chart(ch, "E1")
wb.save("loi.xlsx")
import zipfile, shutil
src = zipfile.ZipFile("loi.xlsx"); dst = zipfile.ZipFile("loi2.xlsx", "w")
for item in src.infolist():
    body = src.read(item.filename)
    if item.filename.startswith("xl/charts/chart"):
        body = body.replace(b"'Dash'!", b"'Ma'!").replace(b">Dash!", b">Ma!")
    dst.writestr(item, body)
dst.writestr("xl/slicers/slicer1.xml", "<slicers/>")
dst.close()
`, dir);
  const r = office(["check", join(dir, "loi2.xlsx"), "--expect", "Dash!A1=2"], hasLibreOffice ? {} : { SIMI_OFFICE_RECALC: "none" });
  assert.equal(r.code, 1);
  assert.equal(r.out.ok, false);
  const text = JSON.stringify(r.out.errors);
  assert.match(text, /Dash!B1.*tham chiếu sheet không có: Data/);
  assert.match(text, /hàm không có trong Excel: VLOOKUPP/);
  assert.match(text, /XLOOKUP cần tiền tố _xlfn\./);
  assert.match(text, /FILTER là hàm mảng tràn ô/);
  assert.match(text, /Dash!B5.*ngoặc/);
  assert.doesNotMatch(text, /Dash!B7/, "dấu ngoặc trong chuỗi không tính");
  assert.match(text, /danh sách chọn Dash!C1.*Không có/);
  assert.match(text, /biểu đồ chart1\.xml.*Ma/);
  assert.match(text, /Dash!A1.*khác mong đợi/);
  if (hasLibreOffice) assert.match(text, /Dash!B6.*#DIV\/0!/);
  const ins = office(["inspect", join(dir, "loi2.xlsx")]);
  assert.ok(ins.out.will_drop_if_saved_with_openpyxl.some((x) => /slicer/.test(x)), "báo trước slicer sẽ mất");
});

test("env và Word: báo đường dẫn Python + thư viện; Word bắt chữ tách dấu (NFD), chỗ chưa điền; set_vn_font đặt font tiếng Việt", { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), "simi-office-doc-"));
  const env = office(["env"], { SIMI_OFFICE_RECALC: "none" });
  assert.equal(env.code, 0);
  assert.ok(env.out.libs.openpyxl);
  assert.equal(env.out.recalc.mode, "none");
  const bad = office(["env", "--need", "khong-co"]);
  assert.equal(bad.code, 2);
  let hasDocx = true;
  try { execFileSync(python, ["-c", "import docx"], { stdio: "ignore" }); } catch { hasDocx = false; }
  if (!hasDocx) return;
  py(`
import unicodedata
from docx import Document
from simi_office import set_vn_font
d = Document(); set_vn_font(d, "Times New Roman", 13)
d.add_paragraph(unicodedata.normalize("NFD", "Báo cáo tiếng Việt")); d.add_paragraph("Kính gửi: {{TEN_KHACH}}")
d.save("a.docx")
d2 = Document(); set_vn_font(d2); d2.add_paragraph("Đầy đủ dấu tiếng Việt"); d2.save("b.docx")
`, dir);
  const a = office(["check", join(dir, "a.docx")], { SIMI_OFFICE_RECALC: "none" });
  assert.equal(a.code, 1);
  assert.match(JSON.stringify(a.out.errors), /NFD/);
  assert.match(JSON.stringify(a.out.warnings), /TEN_KHACH/);
  const b = office(["check", join(dir, "b.docx")], { SIMI_OFFICE_RECALC: "none" });
  assert.equal(b.code, 0);
  assert.equal(b.out.normal_font, "Times New Roman");
  const xml = py(`
import zipfile
print(zipfile.ZipFile("b.docx").read("word/styles.xml").decode("utf-8"))
`, dir);
  assert.match(xml, /w:eastAsia="Times New Roman"/);
});

test("PowerPoint: slide trống, ô mẫu chưa điền, quá nhiều chữ", { skip: skip || (() => { try { execFileSync(python, ["-c", "import pptx"], { stdio: "ignore" }); return false; } catch { return "chưa có python-pptx"; } })() }, () => {
  const dir = mkdtempSync(join(tmpdir(), "simi-office-ppt-"));
  py(`
from pptx import Presentation
p = Presentation()
s1 = p.slides.add_slide(p.slide_layouts[1]); s1.shapes.title.text = "Kết quả"
s1.placeholders[1].text = " ".join(["chữ"] * 120)
p.slides.add_slide(p.slide_layouts[6])
p.save("a.pptx")
`, dir);
  const r = office(["check", join(dir, "a.pptx")]);
  assert.equal(r.code, 1);
  assert.match(JSON.stringify(r.out.errors), /"slide":2.*slide trống/);
  assert.match(JSON.stringify(r.out.warnings), /quá dày/);
});

test("skill simi-tai-lieu: không xui AI từ chối, chỉ đường Python SIMI + trợ thủ, có references Excel / Word-PowerPoint", () => {
  const skill = readFileSync(new URL("../vendor/9router-skills/simi-tai-lieu/SKILL.md", import.meta.url), "utf8");
  assert.match(skill, /không từ chối vì thiếu công cụ/i);
  assert.match(skill, /pdf-runtime/);
  assert.match(skill, /simi_office\.py/);
  assert.match(skill, /codex-runtimes/, "dặn không dò bộ công cụ của app Codex");
  assert.doesNotMatch(skill, /If none is available, explain exactly/);
  for (const ref of ["references/excel.md", "references/word-powerpoint.md"]) {
    assert.ok(existsSync(new URL(`../vendor/9router-skills/simi-tai-lieu/${ref}`, import.meta.url)), ref);
    assert.match(skill, new RegExp(ref.replace(".", "\\.")));
  }
  const server = readFileSync(new URL("../src/server.mjs", import.meta.url), "utf8");
  assert.match(server, /"\/install\/tools\/simi_office\.py"/, "trợ thủ đi theo bộ tự cập nhật");
  const mcp = readFileSync(new URL("../scripts/browser-mcp.mjs", import.meta.url), "utf8");
  assert.match(mcp, /instead of declining/);
});
