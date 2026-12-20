#!/usr/bin/env python3
"""SIMI Office: tro thu cho AI lam file Excel / Word / PowerPoint tren may nguoi dung.

Dong lenh (chay bang Python SIMI: ~/.codex/pdf-runtime):
  python simi_office.py env [--need pptx]          duong dan Python, thu vien, cong cu tinh lai cong thuc
  python simi_office.py inspect FILE               cau truc file + nhung thu openpyxl se lam mat khi luu lai
  python simi_office.py check FILE [--expect 'Dashboard!C5=1250000'] [--show 'Dashboard!B4:F12']
                                                   kiem tra file vua tao: cong thuc, tham chieu, tinh lai bang Excel / LibreOffice

Dung trong script (sys.path them thu muc chua file nay):
  from simi_office import ALL, FMT, crit, read_table, add_list_filter, rename_sheet, autofit, save_new, set_vn_font

Bien moi truong: SIMI_OFFICE_RECALC = auto (mac dinh) | excel | libreoffice | none – tat buoc tinh lai cong thuc.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
import warnings as _warnings
import zipfile
from pathlib import Path

_warnings.filterwarnings("ignore", category=UserWarning, module="openpyxl")

ALL = "Tất cả"
FMT = {
    "vnd": '#,##0" ₫"', "int": "#,##0", "dec": "#,##0.00", "pct": "0.0%",
    "date": "dd/mm/yyyy", "month": "mm/yyyy", "x": '0.00"x"',
}
ERRORS = ("#REF!", "#NAME?", "#VALUE!", "#DIV/0!", "#N/A", "#NUM!", "#NULL!", "#SPILL!", "#CALC!", "#GETTING_DATA")

# Ham Excel: ten thuong + ham moi (tu Excel 2010) can tien to _xlfn. trong file
_CLASSIC = """ABS ACCRINT ACCRINTM ACOS ACOSH ADDRESS AMORDEGRC AMORLINC AND AREAS ASC ASIN ASINH ATAN ATAN2 ATANH AVEDEV AVERAGE
AVERAGEA AVERAGEIF AVERAGEIFS BAHTTEXT BESSELI BESSELJ BESSELK BESSELY BETADIST BETAINV BIN2DEC BIN2HEX BIN2OCT BINOMDIST CALL CEILING
CELL CHAR CHIDIST CHIINV CHITEST CHOOSE CLEAN CODE COLUMN COLUMNS COMBIN COMPLEX CONCATENATE CONFIDENCE CONVERT CORREL COS COSH COUNT
COUNTA COUNTBLANK COUNTIF COUNTIFS COUPDAYBS COUPDAYS COUPDAYSNC COUPNCD COUPNUM COUPPCD COVAR CRITBINOM CUBEKPIMEMBER CUBEMEMBER
CUBEMEMBERPROPERTY CUBERANKEDMEMBER CUBESET CUBESETCOUNT CUBEVALUE CUMIPMT CUMPRINC DATE DATEDIF DATEVALUE DAVERAGE DAY DAYS360 DB DBCS
DCOUNT DCOUNTA DDB DEC2BIN DEC2HEX DEC2OCT DEGREES DELTA DEVSQ DGET DISC DMAX DMIN DOLLAR DOLLARDE DOLLARFR DPRODUCT DSTDEV DSTDEVP DSUM
DURATION DVAR DVARP EDATE EFFECT EOMONTH ERF ERFC ERROR.TYPE EUROCONVERT EVEN EXACT EXP EXPONDIST FACT FACTDOUBLE FALSE FDIST FIND FINDB
FINV FISHER FISHERINV FIXED FLOOR FORECAST FREQUENCY FTEST FV FVSCHEDULE GAMMADIST GAMMAINV GAMMALN GCD GEOMEAN GESTEP GETPIVOTDATA
GROWTH HARMEAN HEX2BIN HEX2DEC HEX2OCT HLOOKUP HOUR HYPERLINK HYPGEOMDIST IF IFERROR IMABS IMAGINARY IMARGUMENT IMCONJUGATE IMCOS IMDIV
IMEXP IMLN IMLOG10 IMLOG2 IMPOWER IMPRODUCT IMREAL IMSIN IMSQRT IMSUB IMSUM INDEX INDIRECT INFO INT INTERCEPT INTRATE IPMT IRR ISBLANK
ISERR ISERROR ISEVEN ISLOGICAL ISNA ISNONTEXT ISNUMBER ISODD ISPMT ISREF ISTEXT KURT LARGE LCM LEFT LEFTB LEN LENB LINEST LN LOG LOG10
LOGEST LOGINV LOGNORMDIST LOOKUP LOWER MATCH MAX MAXA MDETERM MDURATION MEDIAN MID MIDB MIN MINA MINUTE MINVERSE MIRR MMULT MOD MODE
MONTH MROUND MULTINOMIAL N NA NEGBINOMDIST NETWORKDAYS NOMINAL NORMDIST NORMINV NORMSDIST NORMSINV NOT NOW NPER NPV OCT2BIN OCT2DEC
OCT2HEX ODD ODDFPRICE ODDFYIELD ODDLPRICE ODDLYIELD OFFSET OR PEARSON PERCENTILE PERCENTRANK PERMUT PHONETIC PI PMT POISSON POWER PPMT
PRICE PRICEDISC PRICEMAT PROB PRODUCT PROPER PV QUARTILE QUOTIENT RADIANS RAND RANDBETWEEN RANK RATE RECEIVED REGISTER.ID REPLACE
REPLACEB REPT RIGHT RIGHTB ROMAN ROUND ROUNDDOWN ROUNDUP ROW ROWS RSQ RTD SEARCH SEARCHB SECOND SERIESSUM SIGN SIN SINH SKEW SLN SLOPE
SMALL SQRT SQRTPI STANDARDIZE STDEV STDEVA STDEVP STDEVPA STEYX SUBSTITUTE SUBTOTAL SUM SUMIF SUMIFS SUMPRODUCT SUMSQ SUMX2MY2 SUMX2PY2
SUMXMY2 SYD T TAN TANH TBILLEQ TBILLPRICE TBILLYIELD TDIST TEXT TIME TIMEVALUE TINV TODAY TRANSPOSE TREND TRIM TRIMMEAN TRUE TRUNC TTEST
TYPE UPPER VALUE VAR VARA VARP VARPA VDB VLOOKUP WEEKDAY WEEKNUM WEIBULL WORKDAY XIRR XNPV YEAR YEARFRAC YIELD YIELDDISC YIELDMAT ZTEST"""
_NEW = """AGGREGATE ARABIC ARRAYTOTEXT BASE BETA.DIST BETA.INV BINOM.DIST BINOM.DIST.RANGE BINOM.INV BITAND BITLSHIFT BITOR BITRSHIFT BITXOR
BYCOL BYROW CEILING.MATH CEILING.PRECISE CHISQ.DIST CHISQ.DIST.RT CHISQ.INV CHISQ.INV.RT CHISQ.TEST CHOOSECOLS CHOOSEROWS COMBINA CONCAT
CONFIDENCE.NORM CONFIDENCE.T COT COTH COVARIANCE.P COVARIANCE.S CSC CSCH DAYS DECIMAL DETECTLANGUAGE DROP ENCODEURL ERF.PRECISE
ERFC.PRECISE EXPAND EXPON.DIST F.DIST F.DIST.RT F.INV F.INV.RT F.TEST FILTER FILTERXML FLOOR.MATH FLOOR.PRECISE FORECAST.ETS
FORECAST.ETS.CONFINT FORECAST.ETS.SEASONALITY FORECAST.ETS.STAT FORECAST.LINEAR FORMULATEXT GAMMA GAMMA.DIST GAMMA.INV GAMMALN.PRECISE
GAUSS GROUPBY HSTACK HYPGEOM.DIST IFNA IFS IMAGE IMCOSH IMCOT IMCSC IMCSCH IMSEC IMSECH IMSINH IMTAN ISFORMULA ISOMITTED ISOWEEKNUM
LAMBDA LET LOGNORM.DIST LOGNORM.INV MAKEARRAY MAP MAXIFS MINIFS MODE.MULT MODE.SNGL MUNIT NEGBINOM.DIST NETWORKDAYS.INTL NORM.DIST
NORM.INV NORM.S.DIST NORM.S.INV NUMBERVALUE PDURATION PERCENTILE.EXC PERCENTILE.INC PERCENTOF PERCENTRANK.EXC PERCENTRANK.INC
PERMUTATIONA PHI PIVOTBY POISSON.DIST QUARTILE.EXC QUARTILE.INC RANDARRAY RANK.AVG RANK.EQ REDUCE REGEXEXTRACT REGEXREPLACE REGEXTEST RRI
SCAN SEC SECH SEQUENCE SHEET SHEETS SKEW.P SORT SORTBY STDEV.P STDEV.S SWITCH T.DIST T.DIST.2T T.DIST.RT T.INV T.INV.2T T.TEST TAKE
TEXTAFTER TEXTBEFORE TEXTJOIN TEXTSPLIT TOCOL TOROW TRANSLATE TRIMRANGE UNICHAR UNICODE UNIQUE VALUETOTEXT VAR.P VAR.S VSTACK WEBSERVICE
WEIBULL.DIST WORKDAY.INTL WRAPCOLS WRAPROWS XLOOKUP XMATCH XOR Z.TEST"""
CLASSIC = set(_CLASSIC.split())
NEW = set(_NEW.split())
XLWS = {"FILTER", "SORT"}  # Excel ghi la _xlfn._xlws.FILTER / _xlfn._xlws.SORT
# ham mang dong: openpyxl khong ghi duoc cong thuc tran (spill) → Excel chi hien 1 o hoac them @
DYNAMIC = {"FILTER", "UNIQUE", "SORT", "SORTBY", "SEQUENCE", "RANDARRAY", "VSTACK", "HSTACK", "TAKE", "DROP", "TEXTSPLIT", "TOCOL",
           "TOROW", "CHOOSECOLS", "CHOOSEROWS", "EXPAND", "WRAPROWS", "WRAPCOLS", "GROUPBY", "PIVOTBY", "MAKEARRAY", "MAP", "SCAN",
           "BYROW", "BYCOL", "REGEXEXTRACT"}

_STR = re.compile(r'"(?:[^"]|"")*"')
_FUNC = re.compile(r"(?<![\w.!$'])((?:_xlfn\.)?(?:_xlws\.)?[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)*)\s*\(")
_QSHEET = re.compile(r"'((?:[^']|'')+)'!")
_SHEET = re.compile(r"(?<![\w.'\]])([A-Za-z_\u00C0-\uFFFF][\w.\u00C0-\uFFFF]*)!")


def _plain(v):
    import datetime as _dt
    if isinstance(v, _dt.datetime):
        return v.date().isoformat() if (v.hour, v.minute, v.second) == (0, 0, 0) else v.isoformat(sep=" ", timespec="minutes")
    if isinstance(v, (_dt.date, _dt.time)):
        return v.isoformat()
    return str(v)


def _out(obj, code=0):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    text = json.dumps(obj, ensure_ascii=False, indent=1, default=_plain)
    # mang chi co gia tri don → 1 dong (gon, doc nhanh)
    text = re.sub(r"\[\s*\n([^\[\]{}]*?)\n\s*\]", lambda m: "[" + ", ".join(x.strip().rstrip(",") for x in m.group(1).split("\n")) + "]", text)
    print(text)
    sys.exit(code)


def _need_openpyxl():
    try:
        import openpyxl  # noqa: F401
        return openpyxl
    except ImportError:
        _out({"ok": False, "error": "Python này chưa có openpyxl. Dùng Python SIMI (~/.codex/pdf-runtime) hoặc chạy: env --need openpyxl"}, 2)


# ---------------------------------------------------------------- cong thuc

def formula_text(value):
    """Chuoi cong thuc cua o (ke ca ArrayFormula), hoac None."""
    text = getattr(value, "text", value)
    if isinstance(text, str) and text.startswith("="):
        return text
    return None


def _strip_strings(formula):
    return _STR.sub('""', formula)


def formula_functions(formula):
    names = []
    for m in _FUNC.finditer(_strip_strings(formula)):
        raw = m.group(1)
        base = re.sub(r"^(?:_xlfn\.)?(?:_xlws\.)?", "", raw, flags=re.I).upper()
        names.append((raw, base, raw.lower().startswith("_xlfn.")))
    return names


def formula_sheets(formula):
    body = _strip_strings(formula)
    found = [m.group(1).replace("''", "'") for m in _QSHEET.finditer(body)]
    body = _QSHEET.sub("", body)
    found += [m.group(1) for m in _SHEET.finditer(body)]
    return found


def add_xlfn(formula):
    """Them tien to _xlfn. cho ham moi (XLOOKUP, IFS, MAXIFS, TEXTJOIN…) de Excel khong bao #NAME?."""
    parts = re.split(r'("(?:[^"]|"")*")', formula)
    for i in range(0, len(parts), 2):
        def fix(m):
            raw = m.group(1)
            if raw.lower().startswith("_xlfn."):
                return m.group(0)
            base = raw.upper()
            if base in NEW:
                pre = "_xlfn._xlws." if base in XLWS else "_xlfn."
                return pre + base + m.group(0)[len(raw):]
            return m.group(0)
        parts[i] = _FUNC.sub(fix, parts[i])
    return "".join(parts)


def _quote_sheet(name):
    return "'" + name.replace("'", "''") + "'"


def _sheet_ref(name):
    return name if re.fullmatch(r"[A-Za-z_][\w.]*", name) else _quote_sheet(name)


def _replace_sheet_ref(formula, old, new):
    if not formula:
        return formula
    parts = re.split(r'("(?:[^"]|"")*")', formula)
    q_old = re.escape(_quote_sheet(old)) + "!"
    plain = re.compile(r"(?<![\w.'\]\u00C0-\uFFFF])" + re.escape(old) + "!", re.I)
    for i in range(0, len(parts), 2):
        p = re.sub(q_old, lambda m: _quote_sheet(new) + "!", parts[i], flags=re.I)
        if re.fullmatch(r"[A-Za-z_\u00C0-\uFFFF][\w.\u00C0-\uFFFF]*", old):
            p = plain.sub(lambda m: _quote_sheet(new) + "!", p)
        parts[i] = p
    return "".join(parts)


# ---------------------------------------------------------------- helper cho script

def crit(cell):
    """Dieu kien SUMIFS/COUNTIFS theo o loc: chon "Tat ca" → moi gia tri chu (dau *)."""
    return f'IF({cell}="{ALL}","*",{cell})'


def read_table(ws, header_row=None, max_scan=30):
    """Tim dong tieu de + cot du lieu. Tra ve dict: header_row, first_row, last_row, headers, columns {ten: chu cot}, types."""
    from openpyxl.utils import get_column_letter
    if header_row is None:
        best, best_n = 1, -1
        for r in range(1, min(ws.max_row, max_scan) + 1):
            vals = [ws.cell(r, c).value for c in range(1, ws.max_column + 1)]
            texts = [v for v in vals if isinstance(v, str) and v.strip() and not v.startswith("=")]
            if len(texts) >= 2 and len(texts) > best_n:
                best, best_n = r, len(texts)
                if len(texts) >= max(2, sum(v is not None for v in vals) * 0.8):
                    break
        header_row = best
    headers, columns, types = [], {}, {}
    last = header_row
    for c in range(1, ws.max_column + 1):
        h = ws.cell(header_row, c).value
        if h is None or str(h).strip() == "":
            continue
        name = unicodedata.normalize("NFC", str(h).strip())
        letter = get_column_letter(c)
        headers.append(name)
        columns[name] = letter
        kinds = {}
        for r in range(header_row + 1, ws.max_row + 1):
            v = ws.cell(r, c).value
            if v is None or v == "":
                continue
            last = max(last, r)
            k = type(v).__name__
            if k in ("int", "float"):
                k = "number"
            elif k in ("datetime", "date"):
                k = "date"
            elif isinstance(v, str) and v.startswith("="):
                k = "formula"
            kinds[k] = kinds.get(k, 0) + 1
        types[name] = max(kinds, key=kinds.get) if kinds else "empty"
    return {"sheet": ws.title, "header_row": header_row, "first_row": header_row + 1, "last_row": last,
            "headers": headers, "columns": columns, "types": types}


def add_list_filter(wb, ws, cell, values, lists_sheet="DanhSach", include_all=True, default=None):
    """O loc dang danh sach chon (Data Validation). Gia tri ghi vao sheet an `lists_sheet`. Tra ve dia chi vung danh sach."""
    from openpyxl.utils import get_column_letter
    from openpyxl.worksheet.datavalidation import DataValidation
    seen, items = set(), []
    for v in ([ALL] if include_all else []) + [x for x in values if x is not None and str(x).strip() != ""]:
        key = unicodedata.normalize("NFC", str(v)).strip()
        if key not in seen:
            seen.add(key)
            items.append(key)
    if lists_sheet in wb.sheetnames:
        ls = wb[lists_sheet]
    else:
        ls = wb.create_sheet(lists_sheet)
        ls.sheet_state = "hidden"
    col = 1
    while ls.cell(1, col).value is not None:
        col += 1
    letter = get_column_letter(col)
    ls.cell(1, col).value = f"{ws.title}!{cell}"
    for i, v in enumerate(items, start=2):
        ls.cell(i, col).value = v
    ref = f"{_quote_sheet(lists_sheet)}!${letter}$2:${letter}${len(items) + 1}"
    dv = DataValidation(type="list", formula1="=" + ref, allow_blank=False, showDropDown=False)
    dv.error, dv.errorTitle = "Chọn một giá trị trong danh sách", "Giá trị không hợp lệ"
    ws.add_data_validation(dv)
    dv.add(cell)
    ws[cell].value = default if default is not None else (items[0] if items else None)
    return ref


def rename_sheet(wb, old, new):
    """Doi ten sheet va sua moi tham chieu toi no (cong thuc, ten vung, danh sach chon, dinh dang co dieu kien, bieu do trong phien)."""
    if old not in wb.sheetnames:
        raise ValueError(f"Không có sheet {old!r}")
    if len(new) > 31 or re.search(r"[\[\]:*?/\\]", new):
        raise ValueError("Tên sheet tối đa 31 ký tự, không chứa [ ] : * ? / \\")
    wb[old].title = new
    for ws in wb.worksheets:
        for row in ws.iter_rows():
            for c in row:
                f = formula_text(c.value)
                if f and old.lower() in f.lower():
                    if hasattr(c.value, "text"):
                        c.value.text = _replace_sheet_ref(f, old, new)
                    else:
                        c.value = _replace_sheet_ref(f, old, new)
        for dv in getattr(ws.data_validations, "dataValidation", []):
            dv.formula1 = _replace_sheet_ref(dv.formula1, old, new)
            dv.formula2 = _replace_sheet_ref(dv.formula2, old, new)
        for rng in ws.conditional_formatting:
            for rule in rng.rules:
                rule.formula = [_replace_sheet_ref(x, old, new) for x in (rule.formula or [])]
        for chart in getattr(ws, "_charts", []):
            for s in getattr(chart, "series", []):
                for ref in (getattr(s, "val", None), getattr(s, "cat", None), getattr(s, "tx", None)):
                    for attr in ("numRef", "strRef"):
                        r = getattr(ref, attr, None) if ref is not None else None
                        if r is not None and getattr(r, "f", None):
                            r.f = _replace_sheet_ref(r.f, old, new)
    names = wb.defined_names
    items = names.values() if hasattr(names, "values") else getattr(names, "definedName", [])
    for dn in items:
        if dn.attr_text:
            dn.attr_text = _replace_sheet_ref(dn.attr_text, old, new)
    for ws in wb.worksheets:
        for dn in getattr(ws, "defined_names", {}).values() if hasattr(getattr(ws, "defined_names", None), "values") else []:
            if dn.attr_text:
                dn.attr_text = _replace_sheet_ref(dn.attr_text, old, new)
    return wb[new]


def autofit(ws, min_width=8, max_width=60):
    from openpyxl.utils import get_column_letter
    widths = {}
    for row in ws.iter_rows():
        for c in row:
            if c.value is None:
                continue
            text = str(c.value)
            n = 12 if text.startswith("=") else max(len(x) for x in text.split("\n"))
            widths[c.column] = max(widths.get(c.column, 0), n)
    for col, n in widths.items():
        ws.column_dimensions[get_column_letter(col)].width = max(min_width, min(max_width, n * 1.15 + 2))


def save_new(wb, source, suffix="-da-sua", out_dir=None, ext=None):
    """Luu file MOI canh file goc (khong ghi de), them _xlfn., bat tinh lai khi mo. Tra ve duong dan."""
    src = Path(source).resolve()
    ext = ext or src.suffix or ".xlsx"
    folder = Path(out_dir) if out_dir else src.parent
    target = folder / f"{src.stem}{suffix}{ext}"
    n = 2
    while target.exists():
        target = folder / f"{src.stem}{suffix} ({n}){ext}"
        n += 1
    for ws in wb.worksheets:
        for row in ws.iter_rows():
            for c in row:
                f = formula_text(c.value)
                if f:
                    fixed = add_xlfn(f)
                    if fixed != f:
                        if hasattr(c.value, "text"):
                            c.value.text = fixed
                        else:
                            c.value = fixed
    try:
        from openpyxl.workbook.properties import CalcProperties
        wb.calculation = wb.calculation or CalcProperties()
        wb.calculation.fullCalcOnLoad = True
    except Exception:
        pass
    wb.save(str(target))
    return str(target)


def set_vn_font(document, name="Times New Roman", size=13):
    """python-docx: dat font tieng Viet cho Normal + Heading (ca w:eastAsia, w:cs)."""
    from docx.oxml.ns import qn
    from docx.shared import Pt
    for style in document.styles:
        if getattr(style, "type", None) != 1 or not (style.name == "Normal" or style.name.startswith("Heading") or style.name == "Title"):
            continue
        style.font.name = name
        if style.name == "Normal":
            style.font.size = Pt(size)
        rpr = style.element.get_or_add_rPr()
        fonts = rpr.find(qn("w:rFonts"))
        if fonts is None:
            fonts = rpr.makeelement(qn("w:rFonts"), {})
            rpr.append(fonts)
        for key in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
            fonts.set(qn(key), name)
    return document


# ---------------------------------------------------------------- env

def _libreoffice():
    for name in ("soffice", "libreoffice"):
        p = shutil.which(name)
        if p:
            return p
    for p in (r"C:\Program Files\LibreOffice\program\soffice.exe", r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
              "/Applications/LibreOffice.app/Contents/MacOS/soffice"):
        if os.path.exists(p):
            return p
    return None


def _excel_installed():
    if os.name != "nt":
        return False
    try:
        import winreg
        winreg.CloseKey(winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, r"Excel.Application\CLSID"))
        return True
    except Exception:
        return False


PIP_NAMES = {"openpyxl": "openpyxl", "docx": "python-docx", "pptx": "python-pptx", "matplotlib": "matplotlib",
             "pandas": "pandas", "xlsxwriter": "XlsxWriter", "PIL": "Pillow", "pillow": "Pillow"}


def _version(mod):
    try:
        m = __import__(mod)
        return getattr(m, "__version__", "có")
    except Exception:
        return None


def cmd_env(args):
    installed = []
    for need in args.need or []:
        mod = "PIL" if need.lower() == "pillow" else need
        if mod not in PIP_NAMES:
            _out({"ok": False, "error": f"Chỉ cài được: {', '.join(sorted(PIP_NAMES))}"}, 2)
        if _version(mod) is None:
            r = subprocess.run([sys.executable, "-m", "pip", "install", "--disable-pip-version-check", "--quiet", PIP_NAMES[mod]],
                               capture_output=True, text=True, timeout=600)
            if r.returncode != 0:
                _out({"ok": False, "error": f"Không cài được {PIP_NAMES[mod]}: " + (r.stderr or r.stdout)[-400:]}, 1)
            installed.append(PIP_NAMES[mod])
    lo = _libreoffice()
    _out({
        "ok": True, "python": sys.executable, "python_version": sys.version.split()[0], "tool": os.path.abspath(__file__),
        "libs": {k: _version(k) for k in ("openpyxl", "docx", "pptx", "PIL", "matplotlib", "pandas")},
        "installed_now": installed,
        "recalc": {"excel": _excel_installed(), "libreoffice": lo, "mode": os.environ.get("SIMI_OFFICE_RECALC", "auto")},
        "fonts_hint": "Windows: C:\\Windows\\Fonts\\arial.ttf / times.ttf; macOS: /System/Library/Fonts/Supplemental/Arial.ttf",
    })


# ---------------------------------------------------------------- inspect

def _zip_risks(path):
    risks, info = [], {}
    try:
        z = zipfile.ZipFile(path)
    except zipfile.BadZipFile:
        return ["không phải file Office hợp lệ (zip hỏng hoặc file .xls/.doc cũ)"], {}
    names = z.namelist()
    def has(prefix):
        return any(n.startswith(prefix) for n in names)
    info["charts"] = sum(1 for n in names if re.match(r"xl/charts/chart\d+\.xml$", n))
    info["images"] = sum(1 for n in names if n.startswith("xl/media/"))
    info["pivot_tables"] = sum(1 for n in names if re.match(r"xl/pivotTables/pivotTable\d+\.xml$", n))
    info["tables"] = sum(1 for n in names if re.match(r"xl/tables/table\d+\.xml$", n))
    info["macros"] = "xl/vbaProject.bin" in names
    if has("xl/slicers/") or has("xl/slicerCaches/"):
        risks.append("slicer (bộ lọc dạng nút)")
    if has("xl/timelines/") or has("xl/timelineCaches/"):
        risks.append("timeline")
    if has("xl/ctrlProps/"):
        risks.append("nút / ô chọn dạng form control")
    if has("xl/threadedComments/"):
        risks.append("bình luận dạng hội thoại (còn lại ghi chú thường)")
    if has("xl/model/") or "xl/connections.xml" in names or has("xl/queryTables/"):
        risks.append("kết nối dữ liệu / Power Query / Power Pivot")
    if any(re.match(r"xl/charts/(style|colors)\d+\.xml$", n) for n in names):
        risks.append("kiểu dáng biểu đồ có sẵn (biểu đồ vẫn còn nhưng có thể mất màu / kiểu)")
    shapes = sparks = x14cf = 0
    for n in names:
        if re.match(r"xl/drawings/drawing\d+\.xml$", n):
            xml = z.read(n).decode("utf-8", "ignore")
            shapes += len(re.findall(r"<xdr:(?:sp|grpSp|cxnSp)\b", xml))
        elif re.match(r"xl/worksheets/sheet\d+\.xml$", n):
            xml = z.read(n).decode("utf-8", "ignore")
            sparks += xml.count("sparklineGroup>")
            x14cf += xml.count("<x14:conditionalFormatting")
    if shapes:
        risks.append(f"{shapes} hình vẽ / hộp chữ / mũi tên")
    if sparks:
        risks.append("sparkline (biểu đồ nhỏ trong ô)")
    if x14cf:
        risks.append("định dạng có điều kiện kiểu mới (thanh dữ liệu / biểu tượng)")
    if info["macros"]:
        risks.append("macro VBA – chỉ giữ khi mở bằng keep_vba=True và lưu đuôi .xlsm")
    return risks, info


def inspect_xlsx(path, rows=5):
    openpyxl = _need_openpyxl()
    risks, info = _zip_risks(path)
    wb = openpyxl.load_workbook(path, read_only=False, data_only=False)
    vals = openpyxl.load_workbook(path, read_only=True, data_only=True)
    sheets = []
    for ws in wb.worksheets:
        vs = vals[ws.title]
        formulas = 0
        for row in ws.iter_rows():
            for c in row:
                if formula_text(c.value):
                    formulas += 1
        sample = []
        for r, row in enumerate(vs.iter_rows(min_row=1, max_row=min(ws.max_row, 40), values_only=True), start=1):
            if any(v is not None for v in row):
                sample.append([r] + [v if not isinstance(v, str) else v[:40] for v in row[:20]])
            if len(sample) >= rows:
                break
        entry = {"name": ws.title, "state": ws.sheet_state, "dims": ws.dimensions, "rows": ws.max_row, "cols": ws.max_column,
                 "formulas": formulas, "merged": len(ws.merged_cells.ranges), "validations": len(ws.data_validations.dataValidation),
                 "tables": list(ws.tables.keys()), "sample": sample}
        if ws.max_row > 1:
            try:
                t = read_table(ws)
                entry["table_guess"] = {k: t[k] for k in ("header_row", "first_row", "last_row", "columns", "types")}
            except Exception:
                pass
        sheets.append(entry)
    names = wb.defined_names
    dn = list(names.keys()) if hasattr(names, "keys") else [d.name for d in getattr(names, "definedName", [])]
    return {"ok": True, "file": path, "type": "xlsx", "sheets": sheets, "defined_names": dn[:50], **info,
            "will_drop_if_saved_with_openpyxl": risks,
            "note": "Sửa bằng openpyxl: luôn lưu file MỚI (save_new). Có mục trong will_drop… thì báo người dùng 1 câu: file mới sẽ không còn các mục đó."}


def inspect_docx(path):
    import docx
    d = docx.Document(path)
    heads = [(p.style.name, p.text[:80]) for p in d.paragraphs if p.style.name.startswith(("Heading", "Title")) and p.text.strip()]
    return {"ok": True, "file": path, "type": "docx", "paragraphs": len(d.paragraphs), "tables": len(d.tables),
            "images": len(d.inline_shapes), "sections": len(d.sections), "headings": heads[:60],
            "first_text": [p.text[:120] for p in d.paragraphs if p.text.strip()][:8]}


def inspect_pptx(path):
    try:
        from pptx import Presentation
    except ImportError:
        _out({"ok": False, "error": "Chưa có python-pptx: chạy `env --need pptx` rồi thử lại."}, 2)
    p = Presentation(path)
    slides = []
    for i, s in enumerate(p.slides, start=1):
        title = s.shapes.title.text if s.shapes.title is not None and s.shapes.title.has_text_frame else ""
        texts = [sh.text_frame.text[:60] for sh in s.shapes if sh.has_text_frame and sh.text_frame.text.strip()]
        slides.append({"n": i, "layout": s.slide_layout.name, "title": title[:80], "shapes": len(s.shapes), "text": texts[:6]})
    return {"ok": True, "file": path, "type": "pptx", "size": [p.slide_width, p.slide_height], "slides": slides,
            "layouts": [l.name for l in p.slide_layouts]}


def cmd_inspect(args):
    path = os.path.abspath(args.file)
    if not os.path.exists(path):
        _out({"ok": False, "error": "Không thấy file: " + path}, 2)
    ext = Path(path).suffix.lower()
    if ext in (".xlsx", ".xlsm", ".xltx", ".xltm"):
        _out(inspect_xlsx(path, args.rows))
    if ext == ".docx":
        _out(inspect_docx(path))
    if ext == ".pptx":
        _out(inspect_pptx(path))
    _out({"ok": False, "error": "Chỉ đọc cấu trúc .xlsx/.xlsm/.docx/.pptx (file .xls/.doc cũ: mở bằng Excel/Word rồi lưu lại dạng mới)."}, 2)


# ---------------------------------------------------------------- recalc

_EXCEL_PS = r"""
$ErrorActionPreference = 'Stop'
$before = @(Get-Process EXCEL -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
$xl = $null; $wb = $null
try {
  $xl = New-Object -ComObject Excel.Application
  $new = Get-Process EXCEL -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id } | Select-Object -First 1
  if ($new) { [Console]::Out.WriteLine('PID:' + $new.Id); [Console]::Out.Flush() }
  $xl.Visible = $false; $xl.DisplayAlerts = $false; $xl.ScreenUpdating = $false; $xl.AskToUpdateLinks = $false
  try { $xl.AutomationSecurity = 3 } catch {}
  $wb = $xl.Workbooks.Open($env:SIMI_OFFICE_FILE, 0, $false)
  $xl.CalculateFull()
  $wb.Save()
  $wb.Close($false)
  [Console]::Out.WriteLine('OK')
} finally {
  if ($wb) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($wb) }
  if ($xl) { try { $xl.Quit() } catch {}; [void][Runtime.InteropServices.Marshal]::ReleaseComObject($xl) }
  [GC]::Collect(); [GC]::WaitForPendingFinalizers()
}
"""


def _recalc_excel(src, tmp, timeout=90):
    target = os.path.join(tmp, "recalc" + Path(src).suffix)
    shutil.copyfile(src, target)
    env = dict(os.environ, SIMI_OFFICE_FILE=target)
    proc = subprocess.Popen(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", _EXCEL_PS],
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, text=True, encoding="utf-8", errors="ignore",
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    lines, pid = [], {}
    def reader():
        for line in proc.stdout:
            lines.append(line.strip())
            if line.startswith("PID:"):
                pid["v"] = line[4:].strip()
    t = threading.Thread(target=reader, daemon=True)
    t.start()
    try:
        proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        if pid.get("v"):
            subprocess.run(["taskkill", "/PID", pid["v"], "/F"], capture_output=True)
        return None, "Excel không phản hồi sau %ds" % timeout
    t.join(2)
    if "OK" not in lines:
        err = (proc.stderr.read() or "")[-300:] if proc.stderr else ""
        return None, "Excel tính lại lỗi: " + err.strip()
    return target, None


def _recalc_libreoffice(src, tmp, soffice, timeout=150):
    out = os.path.join(tmp, "out")
    os.makedirs(out, exist_ok=True)
    profile = Path(tmp, "lo-profile").as_uri()
    try:
        r = subprocess.run([soffice, f"-env:UserInstallation={profile}", "--headless", "--norestore", "--nologo", "--calc",
                            "--convert-to", "xlsx", "--outdir", out, src], capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return None, "LibreOffice không phản hồi sau %ds" % timeout
    files = [f for f in os.listdir(out) if f.lower().endswith(".xlsx")]
    if r.returncode != 0 or not files:
        return None, "LibreOffice tính lại lỗi: " + (r.stderr or r.stdout)[-300:]
    return os.path.join(out, files[0]), None


def recalc(path, engine="auto"):
    """Tinh lai cong thuc bang Excel (Windows, neu co) hoac LibreOffice. Tra ve (file da tinh, engine, loi)."""
    mode = (os.environ.get("SIMI_OFFICE_RECALC") or engine or "auto").lower()
    if mode in ("0", "off", "false", "none", "no"):
        return None, "none", "tắt bằng SIMI_OFFICE_RECALC"
    tmp = tempfile.mkdtemp(prefix="simi-office-")
    tried = []
    if mode in ("auto", "excel") and _excel_installed():
        f, err = _recalc_excel(path, tmp)
        if f:
            return f, "excel", None
        tried.append(err)
    if mode in ("auto", "libreoffice"):
        lo = _libreoffice()
        if lo:
            f, err = _recalc_libreoffice(path, tmp, lo)
            if f:
                return f, "libreoffice", None
            tried.append(err)
    return None, "none", "; ".join(x for x in tried if x) or "máy chưa có Excel / LibreOffice để tính lại công thức"


# ---------------------------------------------------------------- check

def _cell_range(spec):
    m = re.match(r"^(?:'((?:[^']|'')+)'|([^!]+))!(\$?[A-Z]+\$?\d+(?::\$?[A-Z]+\$?\d+)?)$", spec.strip(), re.I)
    if not m:
        raise ValueError(f"Ô / vùng không hợp lệ: {spec!r} (dạng Sheet!A1 hoặc 'Tên sheet'!A1:D10)")
    return (m.group(1) or m.group(2)).replace("''", "'"), m.group(3).replace("$", "")


def _num(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        s = v.strip().replace("₫", "").replace(" ", "")
        if re.fullmatch(r"-?[\d.]+,\d+", s):
            s = s.replace(".", "").replace(",", ".")
        elif re.fullmatch(r"-?\d{1,3}(\.\d{3})+", s):
            s = s.replace(".", "")
        try:
            return float(s.replace(",", ""))
        except ValueError:
            return None
    return None


def check_xlsx(path, expects=(), shows=(), engine="auto"):
    openpyxl = _need_openpyxl()
    errors, warnings = [], []
    wb = openpyxl.load_workbook(path, data_only=False)
    sheetnames = {n.lower(): n for n in wb.sheetnames}
    defined = set()
    names = wb.defined_names
    dn_items = list(names.values()) if hasattr(names, "values") else list(getattr(names, "definedName", []))
    for d in dn_items:
        defined.add(d.name.upper())
        for s in formula_sheets("=" + (d.attr_text or "")):
            if s.lower() not in sheetnames:
                errors.append({"where": f"tên vùng {d.name}", "problem": f"trỏ tới sheet không có: {s}"})
    sheets, formula_cells, nfc_bad = [], {}, []
    for ws in wb.worksheets:
        if len(ws.title) > 31:
            errors.append({"where": ws.title, "problem": "tên sheet dài quá 31 ký tự"})
        count = 0
        for row in ws.iter_rows():
            for c in row:
                v = c.value
                f = formula_text(v)
                if f:
                    count += 1
                    addr = f"{_sheet_ref(ws.title)}!{c.coordinate}"
                    formula_cells[(ws.title, c.coordinate)] = f
                    probs = []
                    body = _strip_strings(f)
                    if body.count("(") != body.count(")"):
                        probs.append("ngoặc ( ) không cân")
                    if f.count('"') % 2:
                        probs.append("thiếu dấu \" đóng chuỗi")
                    for s in formula_sheets(f):
                        if s.lower() not in sheetnames:
                            probs.append(f"tham chiếu sheet không có: {s}")
                    for raw, base, prefixed in formula_functions(f):
                        if base in CLASSIC:
                            continue
                        if base in NEW:
                            if not prefixed:
                                probs.append(f"{base} cần tiền tố _xlfn. (dùng save_new hoặc add_xlfn) – nếu không Excel báo #NAME?")
                            if base in DYNAMIC and not hasattr(v, "ref"):
                                probs.append(f"{base} là hàm mảng tràn ô – openpyxl không ghi được, Excel chỉ hiện 1 ô; dùng SUMIFS / INDEX / MATCH hoặc tính sẵn bằng Python")
                            continue
                        if base in defined or base.startswith("_XLPM."):
                            continue
                        probs.append(f"hàm không có trong Excel: {raw} → #NAME?")
                    for p in probs:
                        errors.append({"cell": addr, "formula": f[:160], "problem": p})
                elif isinstance(v, str) and len(nfc_bad) < 5 and unicodedata.normalize("NFC", v) != v:
                    nfc_bad.append(f"{ws.title}!{c.coordinate}")
        for dv in ws.data_validations.dataValidation:
            f1 = dv.formula1 or ""
            for s in formula_sheets("=" + f1.lstrip("=")):
                if s.lower() not in sheetnames:
                    errors.append({"where": f"danh sách chọn {ws.title}!{dv.sqref}", "problem": f"trỏ tới sheet không có: {s}"})
            if dv.type == "list" and f1.startswith('"') and len(f1) > 257:
                errors.append({"where": f"danh sách chọn {ws.title}!{dv.sqref}", "problem": "danh sách gõ tay dài quá 255 ký tự – ghi giá trị ra sheet rồi trỏ tới vùng đó"})
        for rng in ws.conditional_formatting:
            for rule in rng.rules:
                for x in rule.formula or []:
                    for s in formula_sheets("=" + x):
                        if s.lower() not in sheetnames:
                            errors.append({"where": f"định dạng có điều kiện {ws.title}!{rng.sqref}", "problem": f"trỏ tới sheet không có: {s}"})
        sheets.append({"name": ws.title, "dims": ws.dimensions, "formulas": count, "state": ws.sheet_state})
    if nfc_bad:
        warnings.append({"problem": "chữ tiếng Việt dạng tách dấu (NFD) – chuẩn hoá NFC trước khi ghi", "cells": nfc_bad})
    # bieu do: tham chieu trong file
    charts = 0
    try:
        z = zipfile.ZipFile(path)
        for n in z.namelist():
            if re.match(r"xl/charts/chart\d+\.xml$", n):
                charts += 1
                xml = z.read(n).decode("utf-8", "ignore")
                for ref in re.findall(r"<(?:\w+:)?f>(.*?)</(?:\w+:)?f>", xml):
                    ref = ref.replace("&apos;", "'").replace("&amp;", "&")
                    for s in formula_sheets("=" + ref):
                        if s.lower() not in sheetnames:
                            errors.append({"where": f"biểu đồ {n.split('/')[-1]}", "problem": f"dữ liệu trỏ tới sheet không có: {s}"})
    except zipfile.BadZipFile:
        errors.append({"problem": "file hỏng (không mở được dạng zip)"})
    # tinh lai cong thuc
    result = {"ok": True, "file": path, "type": "xlsx", "sheets": sheets, "charts": charts}
    values_wb = None
    if formula_cells or expects or shows:
        recalced, used, why = recalc(path, engine)
        result["recalc"] = used
        if recalced:
            values_wb = openpyxl.load_workbook(recalced, data_only=True)
            bad = 0
            for (sheet, coord), f in formula_cells.items():
                if sheet not in values_wb.sheetnames:
                    continue
                val = values_wb[sheet][coord].value
                if isinstance(val, str) and val.strip() in ERRORS:
                    item = {"cell": f"{sheet}!{coord}", "value": val, "formula": f[:160]}
                    if used == "libreoffice" and val == "#NAME?" and "_xlfn." in f.lower():
                        item["note"] = "LibreOffice không có hàm mới này; Excel sẽ tính – kiểm bằng Excel nếu cần"
                        warnings.append(item)
                        continue
                    bad += 1
                    if bad <= 40:
                        errors.append(item)
            if bad > 40:
                errors.append({"problem": f"còn {bad - 40} ô lỗi nữa"})
        else:
            warnings.append({"problem": "chưa tính lại được công thức (" + why + "). Excel sẽ tự tính khi mở file; kiểm số liệu bằng --expect với số tính bằng Python sau khi có Excel / LibreOffice."})
    # so sanh gia tri mong doi
    exp_out = []
    for spec in expects:
        if "=" not in spec:
            errors.append({"problem": f"--expect dạng Sheet!A1=giá trị: {spec!r}"})
            continue
        left, want = spec.split("=", 1)
        sheet, coord = _cell_range(left)
        if values_wb is None:
            exp_out.append({"cell": left, "want": want, "got": None, "pass": None, "note": "chưa tính lại được"})
            continue
        real = sheetnames.get(sheet.lower())
        got = values_wb[real][coord].value if real else None
        a, b = _num(got), _num(want)
        if a is not None and b is not None:
            ok = abs(a - b) <= max(1e-6, abs(b) * 1e-9)
        else:
            ok = str(got).strip() == want.strip()
        exp_out.append({"cell": left, "want": want, "got": got, "pass": ok})
        if not ok:
            errors.append({"cell": left, "problem": f"giá trị {got!r} khác mong đợi {want!r}"})
    if exp_out:
        result["expect"] = exp_out
    show_out = {}
    for spec in shows:
        sheet, rng = _cell_range(spec)
        real = sheetnames.get(sheet.lower())
        src = values_wb if values_wb is not None else openpyxl.load_workbook(path, data_only=True)
        if not real:
            errors.append({"problem": f"--show: không có sheet {sheet}"})
            continue
        cells = src[real][rng]
        if not isinstance(cells, tuple):
            cells = ((cells,),)
        elif cells and not isinstance(cells[0], tuple):
            cells = (cells,)
        grid = [[c.value for c in row] for row in cells][:60]
        show_out[spec] = [row[:20] for row in grid]
    if show_out:
        result["show"] = show_out
    result["errors"], result["warnings"] = errors, warnings
    result["ok"] = not errors
    return result


def check_docx(path):
    import docx
    d = docx.Document(path)
    texts = [p.text for p in d.paragraphs] + [c.text for t in d.tables for r in t.rows for c in r.cells]
    errors, warnings = [], []
    if not any(t.strip() for t in texts):
        errors.append({"problem": "tài liệu trống"})
    nfd = [t[:40] for t in texts if t and unicodedata.normalize("NFC", t) != t][:5]
    if nfd:
        errors.append({"problem": "chữ tiếng Việt dạng tách dấu (NFD) – chuẩn hoá NFC", "examples": nfd})
    left = [t[:60] for t in texts if re.search(r"\{\{|\}\}|lorem ipsum|\[(?:TÊN|NGÀY|ĐIỀN)[^\]]*\]|XXX", t, re.I)][:5]
    if left:
        warnings.append({"problem": "còn chỗ trống / chữ mẫu chưa điền", "examples": left})
    normal = d.styles["Normal"].font.name
    result = {"ok": not errors, "file": path, "type": "docx", "paragraphs": len(d.paragraphs), "tables": len(d.tables),
              "images": len(d.inline_shapes), "normal_font": normal, "errors": errors, "warnings": warnings}
    lo = _libreoffice()
    if lo and os.environ.get("SIMI_OFFICE_RECALC", "auto").lower() not in ("0", "off", "none", "false"):
        tmp = tempfile.mkdtemp(prefix="simi-office-")
        try:
            subprocess.run([lo, f"-env:UserInstallation={Path(tmp, 'lo').as_uri()}", "--headless", "--norestore", "--convert-to", "pdf",
                            "--outdir", tmp, path], capture_output=True, timeout=150)
            pdfs = [f for f in os.listdir(tmp) if f.endswith(".pdf")]
            if pdfs:
                try:
                    import pypdf
                    result["pages"] = len(pypdf.PdfReader(os.path.join(tmp, pdfs[0])).pages)
                except Exception:
                    result["pages"] = "?"
        except Exception:
            pass
    return result


def check_pptx(path):
    try:
        from pptx import Presentation
    except ImportError:
        _out({"ok": False, "error": "Chưa có python-pptx: chạy `env --need pptx` rồi thử lại."}, 2)
    p = Presentation(path)
    errors, warnings, slides = [], [], []
    for i, s in enumerate(p.slides, start=1):
        texts = [sh.text_frame.text for sh in s.shapes if sh.has_text_frame]
        empty_ph = [sh.name for sh in s.placeholders if sh.has_text_frame and not sh.text_frame.text.strip()]
        words = sum(len(t.split()) for t in texts)
        pics = sum(1 for sh in s.shapes if sh.shape_type == 13)
        slides.append({"n": i, "words": words, "pictures": pics, "empty_placeholders": len(empty_ph)})
        if not any(t.strip() for t in texts) and not pics:
            errors.append({"slide": i, "problem": "slide trống"})
        if empty_ph:
            warnings.append({"slide": i, "problem": "ô chữ mẫu chưa điền (hiện 'Click to add…' khi trình chiếu)", "shapes": empty_ph})
        if words > 90:
            warnings.append({"slide": i, "problem": f"{words} chữ – quá dày cho 1 slide, tách bớt"})
        nfd = [t[:40] for t in texts if t and unicodedata.normalize("NFC", t) != t]
        if nfd:
            errors.append({"slide": i, "problem": "chữ tách dấu (NFD) – chuẩn hoá NFC", "examples": nfd[:3]})
        for sh in s.shapes:
            if sh.left is not None and sh.width is not None and (sh.left < 0 or sh.top < 0 or sh.left + sh.width > p.slide_width * 1.01 or sh.top + sh.height > p.slide_height * 1.01):
                warnings.append({"slide": i, "problem": f"'{sh.name}' tràn ra ngoài khung slide"})
    if not slides:
        errors.append({"problem": "chưa có slide nào"})
    return {"ok": not errors, "file": path, "type": "pptx", "slides": slides, "errors": errors, "warnings": warnings}


def cmd_check(args):
    path = os.path.abspath(args.file)
    if not os.path.exists(path):
        _out({"ok": False, "error": "Không thấy file: " + path}, 2)
    ext = Path(path).suffix.lower()
    if ext in (".xlsx", ".xlsm", ".xltx", ".xltm"):
        r = check_xlsx(path, args.expect or [], args.show or [], args.engine)
    elif ext == ".docx":
        r = check_docx(path)
    elif ext == ".pptx":
        r = check_pptx(path)
    else:
        _out({"ok": False, "error": "check hỗ trợ .xlsx/.xlsm/.docx/.pptx"}, 2)
    _out(r, 0 if r["ok"] else 1)


def main(argv=None):
    import argparse
    ap = argparse.ArgumentParser(prog="simi_office", description="Trợ thủ Excel / Word / PowerPoint của SIMI")
    sub = ap.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("env")
    e.add_argument("--need", action="append", help="cài thư viện còn thiếu: pptx, docx, openpyxl, matplotlib, pandas, pillow, xlsxwriter")
    i = sub.add_parser("inspect")
    i.add_argument("file")
    i.add_argument("--rows", type=int, default=5)
    c = sub.add_parser("check")
    c.add_argument("file")
    c.add_argument("--expect", action="append", help="Sheet!A1=giá trị mong đợi (số tính bằng Python từ dữ liệu gốc)")
    c.add_argument("--show", action="append", help="in giá trị đã tính của vùng, vd 'Dashboard tổng quan'!B4:F12")
    c.add_argument("--engine", default="auto", choices=["auto", "excel", "libreoffice", "none"])
    args = ap.parse_args(argv)
    {"env": cmd_env, "inspect": cmd_inspect, "check": cmd_check}[args.cmd](args)


if __name__ == "__main__":
    main()
