import requests_async as requests


async def main(args: Args) -> Output:
    import csv
    import io
    import json
    import re
    import zipfile
    import xml.etree.ElementTree as ET
    from datetime import datetime, timedelta
    from urllib.parse import parse_qs, unquote, urlparse

    S = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
    R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
    W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
    LIMIT = 12 * 1024 * 1024
    DATE_IDS = {*range(14, 23), *range(27, 37), *range(45, 48), *range(50, 59)}

    def links(value):
        if not value:
            return []
        if isinstance(value, str):
            text = value.strip()
            if text[:1] in '[{':
                try:
                    return links(json.loads(text))
                except ValueError:
                    return []
            return [text] if text.startswith('http') else []
        if isinstance(value, dict):
            return links(value.get('url') or value.get('file_url') or value.get('uri'))
        return [link for item in value for link in links(item)]

    def name_of(link):
        parsed = urlparse(link)
        query = parse_qs(parsed.query)
        for key in ('x-wf-file_name', 'filename', 'file_name'):
            if query.get(key):
                return unquote(query[key][0])
        return unquote(parsed.path.rsplit('/', 1)[-1])

    def line(cells):
        buffer = io.StringIO()
        csv.writer(buffer, lineterminator='').writerow(cells)
        return buffer.getvalue()

    def column(ref):
        number = 0
        for char in re.match(r'[A-Z]+', ref).group(0):
            number = number * 26 + ord(char) - 64
        return number - 1

    # 单元格格式里带年月日的才是日期，Excel 里存的是从 1899-12-30 数起的天数。
    def date_styles(book):
        if 'xl/styles.xml' not in book.namelist():
            return set()
        root = ET.fromstring(book.read('xl/styles.xml'))
        custom = {int(item.get('numFmtId')) for item in root.iter(S + 'numFmt')
                  if re.search(r'[yd年]', re.sub(r'"[^"]*"|\[[^\]]*\]|\\.', '', item.get('formatCode', '')), re.I)}
        formats = root.find(S + 'cellXfs')
        return {index for index, item in enumerate(formats if formats is not None else [])
                if int(item.get('numFmtId', 0)) in DATE_IDS | custom}

    def number(text, is_date):
        value = float(text)
        if is_date and value > 1:
            return (datetime(1899, 12, 30) + timedelta(days=int(value))).strftime('%Y-%m-%d')
        return str(int(value)) if value == int(value) else repr(value)

    def text_of(node, tag):
        return ''.join(item.text or '' for item in node.iter(tag))

    def read_cell(cell, shared, dates):
        kind, value = cell.get('t'), cell.find(S + 'v')
        if kind == 'inlineStr':
            return text_of(cell, S + 't')
        if value is None or value.text is None:
            return ''
        if kind == 's':
            return shared[int(value.text)]
        if kind == 'b':
            return '是' if value.text == '1' else '否'
        if kind in ('str', 'e', 'd'):
            return value.text
        return number(value.text, int(cell.get('s', 0)) in dates)

    def xlsx(book):
        shared = []
        if 'xl/sharedStrings.xml' in book.namelist():
            for item in ET.fromstring(book.read('xl/sharedStrings.xml')).findall(S + 'si'):
                for hint in item.findall(S + 'rPh'):
                    item.remove(hint)
                shared.append(text_of(item, S + 't'))
        dates = date_styles(book)
        targets = {item.get('Id'): item.get('Target') for item in ET.fromstring(book.read('xl/_rels/workbook.xml.rels'))}
        sheets = []
        for sheet in ET.fromstring(book.read('xl/workbook.xml')).iter(S + 'sheet'):
            path = targets[sheet.get(R + 'id')].lstrip('/')
            rows = []
            for row in ET.fromstring(book.read(path if path.startswith('xl/') else 'xl/' + path)).iter(S + 'row'):
                while len(rows) < int(row.get('r', len(rows) + 1)) - 1:
                    rows.append('')
                cells = []
                for cell in row.findall(S + 'c'):
                    at = column(cell.get('r')) if cell.get('r') else len(cells)
                    cells.extend([''] * (at - len(cells)))
                    cells.append(read_cell(cell, shared, dates).strip())
                rows.append(line(cells))
            sheets.append((sheet.get('name'), '\n'.join(rows)))
        return sheets

    def docx(book):
        rows = []
        for item in ET.fromstring(book.read('word/document.xml')).find(W + 'body'):
            if item.tag == W + 'p' and text_of(item, W + 't').strip():
                rows.append(text_of(item, W + 't').strip())
            elif item.tag == W + 'tbl':
                rows.extend(line([text_of(cell, W + 't').strip() for cell in row.findall(W + 'tc')]) for row in item.iter(W + 'tr'))
        return '\n'.join(rows)

    def read(name, data):
        stem = re.sub(r'\.\w+$', '', name)
        if data[:2] == b'PK':
            book = zipfile.ZipFile(io.BytesIO(data))
            if 'xl/workbook.xml' in book.namelist():
                sheets = xlsx(book)
                return [(stem if len(sheets) == 1 else title, body) for title, body in sheets]
            if 'word/document.xml' in book.namelist():
                return [(stem, docx(book))]
            raise ValueError
        for encoding in ('utf-8-sig', 'gb18030'):
            try:
                text = data.decode(encoding)
            except UnicodeDecodeError:
                continue
            if '\x00' in text:
                break
            return [(stem, text)]
        raise ValueError

    texts, failed, pdfs, pdf_names = [], [], [], []
    for link in links(args.params.get('file')):
        name = name_of(link)
        try:
            response = await requests.get(link, timeout=30)
            if response.status_code != 200 or len(response.content) > LIMIT:
                raise ValueError
            if response.content[:5] == b'%PDF-':
                pdfs.append(link)
                pdf_names.append(re.sub(r'\.\w+$', '', name))
                continue
            for title, body in read(name, response.content):
                texts.append(body if re.search(r'^===.+===\s*$', body, re.M) else f'==={title}===\n{body}')
        except Exception:
            failed.append(name or '这份文件')
    error = f"{'、'.join(failed)}没读出来，请换成 xlsx 或 csv 再发。" if failed else ''

    def rows(name):
        return json.dumps(args.params.get(name) or [], ensure_ascii=False, default=str)

    return {'file_text': '\n'.join(texts), 'file_error': error, 'has_pdf': bool(pdfs), 'pdfs': pdfs, 'pdf_names': json.dumps(pdf_names, ensure_ascii=False), 'history': rows('history'), 'signed': rows('signed')}
