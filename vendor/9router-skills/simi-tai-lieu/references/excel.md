# Excel bằng Python SIMI: công thức, danh sách chọn, biểu đồ, Dashboard

Đọc khi việc Excel vượt quá sửa vài ô: đổi tên / thêm sheet, cột tính, bảng tổng hợp,
ô lọc dạng danh sách chọn, KPI liên động, biểu đồ, định dạng có điều kiện, Dashboard.

## Chạy script

- Python SIMI có sẵn openpyxl: Windows `%USERPROFILE%\.codex\pdf-runtime\Scripts\python.exe`,
  macOS / Linux `~/.codex/pdf-runtime/bin/python`. Không dùng Python hệ thống, không pip vào đó.
- Trợ thủ `~/.codex/tools/simi_office.py`: `inspect`, `check`, `env --need <thư viện>` và hàm dùng trong script.
- Viết MỘT file `.py` trong thư mục tạm, chạy, sửa, chạy lại cùng file. PowerShell:
  `& "$env:USERPROFILE\.codex\pdf-runtime\Scripts\python.exe" "$env:TEMP\vanphong-ai-nhap\dash.py" "D:\bao-cao.xlsx"`.
- Chưa có `simi_office.py` (máy chưa cập nhật): vẫn làm bằng openpyxl theo mẫu dưới, tự đặt
  `wb.calculation.fullCalcOnLoad = True`, lưu tên mới, rồi đọc lại bằng `document_read`.

## Quy tắc công thức (Excel mở là đúng)

- Dùng hàm cổ điển chắc chạy mọi bản Excel: SUMIFS, COUNTIFS, AVERAGEIFS, INDEX + MATCH, IFERROR,
  SUMPRODUCT, LARGE, RANK, EDATE, EOMONTH, TEXT.
- Không dùng hàm mảng tràn ô (FILTER, UNIQUE, SORT, SEQUENCE, VSTACK, LET…): openpyxl không ghi được
  vùng tràn, Excel chỉ hiện 1 ô. Danh sách duy nhất / top N: tính bằng Python rồi ghi giá trị, số liệu vẫn
  bằng SUMIFS theo từng dòng.
- Hàm mới (XLOOKUP, IFS, MAXIFS, TEXTJOIN…) cần tiền tố `_xlfn.`; `save_new` tự thêm.
- Vùng dữ liệu cố định có chừa chỗ: `'GMV MAX'!$F$4:$F$2300` (dòng cuối + 2000) – thêm dữ liệu vẫn tính.
- Lọc "Tất cả": điều kiện `IF($C$4="Tất cả","*",$C$4)` (hàm `crit("$C$4")`). Dấu `*` chỉ khớp ô chữ:
  cột lọc là số / ngày thì lọc bằng khoảng `">="&$C$5`, `"<="&$F$5`.
- Chia: luôn `IFERROR(a/b,0)`. Không ghi số cứng thay cho công thức khi người dùng cần liên động.
- Ngày dạng chữ ("01/10/2026" là text) không lọc được bằng khoảng: chuyển thành ngày thật ở cột phụ
  hoặc trong Python trước, nói 1 câu cho người dùng biết.

## Mẫu Dashboard (đã chạy thật, sửa tên sheet / cột theo file)

```python
import os, sys
sys.path.insert(0, os.path.expanduser("~/.codex/tools"))
import openpyxl
from openpyxl.chart import BarChart, LineChart, Reference
from openpyxl.formatting.rule import DataBarRule
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation
from simi_office import FMT, crit, read_table, add_list_filter, rename_sheet, autofit, save_new

SRC = sys.argv[1]
wb = openpyxl.load_workbook(SRC)                       # .xlsm: load_workbook(SRC, keep_vba=True)
data = wb["GMV MAX"]
t = read_table(data)                                   # dòng tiêu đề, dòng đầu / cuối, {tên cột: chữ cột}
c, first, last = t["columns"], t["first_row"], t["last_row"] + 2000
R = lambda name: f"'{data.title}'!${c[name]}${first}:${c[name]}${last}"
vals = lambda name: sorted({data[f"{c[name]}{r}"].value for r in range(first, t["last_row"] + 1)} - {None})

ws = rename_sheet(wb, "Sheet1", "Dashboard tổng quan")   # sửa luôn mọi công thức trỏ tới tên cũ
ws.delete_rows(1, ws.max_row); ws.sheet_view.showGridLines = False
ws["B2"] = "Dashboard tổng quan"; ws["B2"].font = Font(size=16, bold=True)

for label, name, cell in [("B4", "Chiến dịch", "C4"), ("E4", "Sản phẩm", "F4")]:
    ws[label] = name; add_list_filter(wb, ws, cell, vals(name))   # danh sách chọn, mặc định "Tất cả"
dates = vals("Ngày")
ws["B5"], ws["C5"], ws["E5"], ws["F5"] = "Từ ngày", dates[0], "Đến ngày", dates[-1]
dv = DataValidation(type="date", operator="between", formula1="DATE(2000,1,1)", formula2="DATE(2100,12,31)")
ws.add_data_validation(dv); dv.add("C5"); dv.add("F5")
ws["C5"].number_format = ws["F5"].number_format = FMT["date"]

F = (f"{R('Chiến dịch')},{crit('$C$4')},{R('Sản phẩm')},{crit('$F$4')},"
     f"{R('Ngày')},\">=\"&$C$5,{R('Ngày')},\"<=\"&$F$5")          # điều kiện lọc dùng chung
S = lambda col, extra="": f"SUMIFS({R(col)},{F}{extra})"

kpis = [("Chi phí", "=" + S("Chi phí (₫)"), FMT["vnd"]), ("GMV", "=" + S("GMV (₫)"), FMT["vnd"]),
        ("ROI", "=IFERROR(C9/B9,0)", FMT["x"]), ("Đơn hàng", "=" + S("Đơn hàng"), FMT["int"])]
for i, (label, formula, fmt) in enumerate(kpis):
    ws.cell(8, 2 + i, label).font = Font(color="6B7280")
    v = ws.cell(9, 2 + i, formula); v.number_format, v.font = fmt, Font(size=14, bold=True)

top = 12                                               # bảng theo chiến dịch = nguồn biểu đồ
for j, h in enumerate(["Chiến dịch", "Chi phí", "GMV", "ROI"]):
    ws.cell(top, 2 + j, h).font = Font(bold=True)
items = vals("Chiến dịch")
for i, item in enumerate(items):
    r = top + 1 + i; extra = f",{R('Chiến dịch')},$B${r}"
    ws.cell(r, 2, item)
    ws.cell(r, 3, "=" + S("Chi phí (₫)", extra)).number_format = FMT["vnd"]
    ws.cell(r, 4, "=" + S("GMV (₫)", extra)).number_format = FMT["vnd"]
    ws.cell(r, 5, f"=IFERROR(D{r}/C{r},0)").number_format = FMT["x"]
end = top + len(items)
ws.conditional_formatting.add(f"D{top+1}:D{end}", DataBarRule(start_type="min", end_type="max", color="F2B705"))

bar = BarChart(); bar.type = "col"; bar.title = "GMV và chi phí theo chiến dịch"; bar.width, bar.height = 16, 7.5
bar.add_data(Reference(ws, min_col=3, max_col=4, min_row=top, max_row=end), titles_from_data=True)
bar.set_categories(Reference(ws, min_col=2, min_row=top + 1, max_row=end))
bar.y_axis.numFmt = "#,##0"; bar.plotVisOnly = False
ws.add_chart(bar, "H12")
# Xu hướng theo ngày: ghi danh sách ngày ở sheet "TinhToan" (ẩn), mỗi dòng SUMIFS(..., cột Ngày, $A2)
# kèm điều kiện lọc trỏ sang 'Dashboard tổng quan'!$C$4…; LineChart đọc từ đó; series.smooth = False.

autofit(ws, 10, 26); ws.freeze_panes = "A7"
ws.page_setup.orientation = "landscape"; ws.page_setup.fitToWidth = 1; ws.page_setup.fitToHeight = 0
ws.sheet_properties.pageSetUpPr.fitToPage = True
print(save_new(wb, SRC, suffix="-dashboard"))         # file mới cạnh file gốc, không ghi đè
```

## Kiểm tra trước khi báo xong (bắt buộc)

1. Tính vài số bằng Python thẳng từ dữ liệu gốc (tổng GMV, tổng chi phí, 1 chiến dịch).
2. `python simi_office.py check "<file mới>" --expect "'Dashboard tổng quan'!C9=1909585000" --show "'Dashboard tổng quan'!B8:F9"`
   – tính lại công thức bằng Excel (Windows có Excel) hoặc LibreOffice, báo ô lỗi (#REF!, #NAME?, #DIV/0!…),
   sheet / hàm sai, danh sách chọn và biểu đồ trỏ sai.
3. `ok: false` → sửa script, chạy lại, check lại. Thử đổi 1 ô lọc trên bản sao để chắc KPI đổi theo.
4. `recalc: none` (máy chưa có Excel / LibreOffice): báo "Excel sẽ tự tính khi mở file", không nói đã kiểm số.

## Giới hạn thật – làm phương án gần nhất, nói 1 câu

- PivotTable / Slicer / Timeline mới: openpyxl không tạo được → bảng SUMIFS + danh sách chọn như mẫu trên
  (cùng tác dụng lọc liên động). Cần Slicer thật thì hướng dẫn người dùng chèn trong Excel 3 bước.
- `inspect` báo `will_drop_if_saved_with_openpyxl` (slicer, hình vẽ, sparkline…): làm vào file mới, file gốc
  giữ nguyên, nói rõ file mới không còn các mục đó.
- Macro VBA: giữ được (`keep_vba=True`, lưu `.xlsm`), không viết macro mới trừ khi người dùng yêu cầu.
- File .xls cũ: nhờ người dùng mở bằng Excel và Lưu thành .xlsx, hoặc chuyển bằng LibreOffice nếu máy có.
