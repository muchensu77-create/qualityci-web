# 把 20 条术语和 7 条规则写成知识库用的 Word：python3 scripts/agent-terms.py
import json
import re
from pathlib import Path

from docx import Document

root = Path(__file__).resolve().parent.parent
terms = json.loads((root / 'data/terms.json').read_text('utf8'))
readme = (root / 'README.md').read_text('utf8')
fixes = dict(re.findall(r"(R00\d): \{ name: '[^']+', fix: '([^']+)'", (root / 'src/core/constants.js').read_text('utf8')))
names = dict(re.findall(r"(R00\d): \{ name: '([^']+)'", (root / 'src/core/constants.js').read_text('utf8')))

book = Document()
for item in terms:
    # 别名不都是“也叫”的意思，说法有讲究的那几条单独写好标题行。
    others = [name for name in item['aliases'] if name != item['title']]
    heading = item.get('heading') or item['title'] + (f"（也叫{'、'.join(others)}）" if others else '')
    book.add_paragraph(f'### {heading}')
    book.add_paragraph(item['text'])
    book.add_paragraph(item['example'])
for rule, checks in re.findall(r'^\| (R00\d) \| (.+?) \|$', readme, re.M):
    book.add_paragraph(f'### 规则 {rule} {names[rule]}')
    book.add_paragraph(f'查什么：{checks}。')
    book.add_paragraph(f'没过怎么改：{fixes[rule]}')
path = root / 'agent/术语和规则.docx'
book.save(path)
print(path, sum(1 for item in book.paragraphs if item.text.startswith('###')), '段')
