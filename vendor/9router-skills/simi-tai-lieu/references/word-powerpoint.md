# Word và PowerPoint bằng Python SIMI

Đọc khi cần Word có bố cục (mục lục, đầu / chân trang, bảng định dạng, ảnh, biểu đồ) hoặc
làm / sửa slide PowerPoint. Văn bản thường chỉ có tiêu đề + đoạn + bảng: dùng `document_create` nếu có.

Python SIMI: Windows `%USERPROFILE%\.codex\pdf-runtime\Scripts\python.exe`, macOS / Linux
`~/.codex/pdf-runtime/bin/python`. Có sẵn python-docx, openpyxl, pypdf. PowerPoint cần python-pptx:
`python ~/.codex/tools/simi_office.py env --need pptx` (tự cài 1 lần, cần mạng). Biểu đồ dạng ảnh:
`--need matplotlib`, đặt font tiếng Việt (Arial / Times) cho matplotlib.

## Word (python-docx)

```python
import os, sys, unicodedata
sys.path.insert(0, os.path.expanduser("~/.codex/tools"))
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.shared import Cm, Pt
from simi_office import set_vn_font

N = lambda s: unicodedata.normalize("NFC", s)
doc = Document()                        # sửa file có sẵn: Document("D:/hop-dong.docx"), lưu tên mới
set_vn_font(doc, "Times New Roman", 13) # Normal + Heading, có cả w:eastAsia / w:cs
sec = doc.sections[0]
sec.left_margin, sec.right_margin, sec.top_margin, sec.bottom_margin = Cm(3), Cm(2), Cm(2), Cm(2)
doc.add_heading(N("BÁO CÁO KẾT QUẢ QUÝ III"), level=1).alignment = WD_ALIGN_PARAGRAPH.CENTER
doc.add_paragraph(N("Doanh thu tăng 18% so với quý trước."))
table = doc.add_table(rows=1, cols=3); table.style = "Table Grid"
for cell, text in zip(table.rows[0].cells, ["Kênh", "Doanh thu", "Tỷ trọng"]):
    cell.text = N(text); cell.paragraphs[0].runs[0].bold = True
for row in [("Shopee", "1.250.000.000", "52%"), ("TikTok", "820.000.000", "34%")]:
    for cell, text in zip(table.add_row().cells, row):
        cell.text = N(text)
footer = sec.footer.paragraphs[0]; footer.text = N("Công ty … – Tài liệu nội bộ")
doc.save(out_path)                       # out_path: file MỚI trong thư mục làm việc
```

- Sửa file có sẵn mà chỉ thay chữ: dùng `document_edit` (giữ nguyên định dạng). Sửa cấu trúc (thêm bảng,
  mục, đổi lề, đầu trang): python-docx, lưu file mới.
- Mục lục: chèn trường TOC rồi dặn người dùng bấm Cập nhật mục lục khi mở (python-docx không tự đánh số trang).
- Ảnh: `doc.add_picture(path, width=Cm(15))`. Ngắt trang: `doc.add_page_break()`.

## PowerPoint (python-pptx)

```python
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE
from pptx.util import Inches, Pt

prs = Presentation()                     # có mẫu của công ty: Presentation("mau.pptx")
prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)   # 16:9
s = prs.slides.add_slide(prs.slide_layouts[5])                    # tiêu đề + trống
s.shapes.title.text = "Kết quả GMV MAX tháng 11"
box = s.shapes.add_textbox(Inches(0.7), Inches(1.6), Inches(5.5), Inches(4)).text_frame
box.word_wrap = True
for i, line in enumerate(["GMV 1,91 tỷ ₫ (+12%)", "ROI 5,4x", "Nồi chiên dẫn đầu đơn hàng"]):
    p = box.paragraphs[0] if i == 0 else box.add_paragraph()
    p.text, p.font.size, p.font.name = line, Pt(22), "Arial"
data = CategoryChartData(); data.categories = ["Máy hút bụi", "Nồi chiên", "Quạt"]
data.add_series("GMV (triệu ₫)", (749, 644, 250))
chart = s.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(6.6), Inches(1.5), Inches(6.2), Inches(4.8), data).chart
chart.plots[0].series[0].format.fill.solid(); chart.plots[0].series[0].format.fill.fore_color.rgb = RGBColor(0xF2, 0xB7, 0x05)
prs.save(out_path)
```

- Mỗi slide 1 ý, tối đa ~6 dòng / 60 chữ; chữ ≥ 18 pt; font Arial hoặc font mẫu công ty có tiếng Việt.
- Biểu đồ trong pptx là biểu đồ thật (sửa số liệu được trong PowerPoint) – ưu tiên hơn ảnh.
- Xem trước: LibreOffice có trên máy thì chuyển PDF để nhìn (`soffice --headless --convert-to pdf`).

## Kiểm tra

`python simi_office.py check "<file>"`: Word – trống, chữ tách dấu (NFD), chỗ trống chưa điền, số trang
(nếu có LibreOffice); PowerPoint – slide trống, ô "Click to add…" chưa điền, slide quá nhiều chữ, hình
tràn khung, chữ tách dấu. `ok: false` → sửa rồi check lại.
