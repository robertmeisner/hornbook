"""Checks the website before anybody publishes it. Needs Python 3 and nothing else.

python check.py                      exit code 1 and a list when a local link or picture is missing, when the page asks another
                                     server for something, when a picture has no text for people who cannot see it, or when a
                                     picture is over 250 kB
python check.py --site <folder>      the same for a website that is not in the folder site/ beside this file
python check.py --private <program>  also looks for private words, in the website and beside this file. The program is not part
                                     of the repository. It is called with "text" and a folder, and ends with 0 if it finds none
python check.py --self-test          tries these checks on small broken pages
"""
import argparse, posixpath, re, shutil, subprocess, sys, tempfile
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit

HERE = Path(__file__).resolve().parent
SITE = 'https://robertmeisner.github.io/hornbook/'
# The public addresses of the repository and of the website hold the name of the account. Nothing else may hold it.
PUBLIC = ('github.com/robertmeisner/hornbook', 'robertmeisner.github.io/hornbook')
NEEDED = ('index.html', 'style.css', 'favicon.svg', '404.html', '.nojekyll')
ELSEWHERE = re.compile(r'(?:\b(?:https?|wss?):)?//[\w\[]', re.I)
NETWORK = re.compile(r'\b(?:fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource|importScripts)\b|\bimport\b')


class Page(HTMLParser):
    """Collects what one HTML or SVG file refers to."""

    def __init__(self, text):
        super().__init__()
        self.refs, self.ids, self.asks, self.mute = [], set(), [], []
        self.code = self.link = None  # link: the words and the silent pictures of the link that is open
        self.feed(text)
        self.close()

    def handle_starttag(self, tag, attrs):
        a = {name: value or '' for name, value in attrs}
        self.ids.add(a.get('id'))
        self.code = tag if tag in ('script', 'style') else None
        if tag == 'a':
            self.link = ['', []]
        if tag == 'img' and not a.get('alt', '').strip():
            # An empty text is right for a picture beside the words of the same link, and nowhere else.
            (self.link[1] if self.link and 'alt' in a else self.mute).append(a.get('src'))
        for name, value in a.items():
            if name in ('href', 'src', 'poster'):
                self.refs.append(value)
            if name == 'srcset':
                self.refs += [part.split()[0] for part in value.split(',') if part.strip()]
            if tag == 'meta' and value.startswith(SITE):
                self.refs.append(value[len(SITE):] or './')  # the preview for links needs full addresses, also of our own files
            elif (tag, name) != ('a', 'href') and not name.startswith('xmlns') and ELSEWHERE.search(value):
                self.asks.append(f'<{tag} {name}="{value}">')

    def handle_endtag(self, tag):
        self.code = None
        if tag == 'a' and self.link:
            if not self.link[0].strip():
                self.mute += self.link[1]
            self.link = None

    def handle_data(self, data):
        if self.link:
            self.link[0] += data
        if self.code:
            self.asks += [f'<{self.code}> {m.group()}' for m in ELSEWHERE.finditer(data)]
        if self.code == 'script':
            self.asks += [f'<script> {m.group()}' for m in NETWORK.finditer(data)]


def faults(site):
    files = {p.relative_to(site).as_posix(): p for p in site.rglob('*') if p.is_file()}  # real spelling: Pages tells a from A
    pages = {name: Page(p.read_text(encoding='utf-8')) for name, p in files.items() if p.suffix in ('.html', '.svg')}
    refs = [(name, ref) for name, page in pages.items() for ref in page.refs]
    found = [f'{name}: is missing' for name in NEEDED if name not in files]
    for name, page in pages.items():
        found += [f'{name}: asks another server: {ask}' for ask in page.asks]
        found += [f'{name}: picture without a text: {src}' for src in page.mute]
    for name, p in files.items():
        if p.suffix == '.css':
            text = p.read_text(encoding='utf-8')
            found += [f'{name}: asks another server: {m.group()}' for m in ELSEWHERE.finditer(text)]
            refs += [(name, ref) for ref in re.findall(r'url\(\s*["\']?([^"\')]+)', text)]
        if p.suffix in ('.webp', '.png', '.jpg') and p.stat().st_size > 250_000:
            found.append(f'{name}: is over 250 kB')
    for name, ref in refs:
        to = urlsplit(ref)
        if to.scheme or to.netloc:
            continue
        if to.path.startswith('/'):
            found.append(f'{name}: starts at the root of the server, the site is served from a folder: {ref}')
            continue
        target = posixpath.normpath(posixpath.join(posixpath.dirname(name), unquote(to.path))) if to.path else name
        if to.path.endswith('/') or target == '.':
            target = posixpath.normpath(posixpath.join(target, 'index.html'))
        if target not in files or (to.fragment and target in pages and to.fragment not in pages[target].ids):
            found.append(f'{name}: is missing: {ref}')
    return found


def private_words(program, folder):
    with tempfile.TemporaryDirectory() as copy:
        shutil.copytree(folder, copy, dirs_exist_ok=True, ignore=shutil.ignore_patterns('__pycache__'))
        for p in Path(copy).rglob('*'):
            if p.suffix in ('.html', '.css', '.svg', '.md', '.py', '.yml'):
                text = p.read_text(encoding='utf-8').replace('<wbr>', '')
                for address in PUBLIC:
                    text = re.sub(re.escape(address) + r'(?![\w-])', 'public-address', text)
                p.write_text(text, encoding='utf-8')
        done = subprocess.run([sys.executable, str(program), 'text', copy], capture_output=True, text=True, encoding='utf-8', errors='replace')
        return [] if done.returncode == 0 else [f'private words: {(done.stdout + done.stderr).strip()}'.replace(copy, folder.name)]


def self_test(program):
    good = '<a href="./"><img src="a.png" alt="">Home</a> <a href="https://example.org/">x</a> <p id="here"><a href="#here">y</a>' \
        f'<meta property="og:url" content="{SITE}"><meta property="og:image" content="{SITE}a.png">'
    broken = {
        '<img src="no.png" alt="x">': 'is missing', '<a href="A.png">x</a>': 'is missing', '<a href="#nowhere">x</a>': 'is missing',
        '<source srcset="a.png 1x, no.png 2x">': 'is missing', '<a href="/a.png">x</a>': 'root of the server',
        '<img src="a.png">': 'without a text', '<img src="a.png" alt=" ">': 'without a text',
        '<a href="./"><img src="a.png" alt=""></a>': 'without a text',
        '<script src="//cdn.example.org/x.js"></script>': 'another server', '<script>fetch("a.png")</script>': 'another server',
        '<link rel="stylesheet" href="https://example.org/x.css">': 'another server',
        '<style>@import "https://example.org/x.css"</style>': 'another server',
        '<p style="background: url(https://example.org/x.png)">': 'another server',
        f'<meta property="og:image" content="{SITE}no.png">': 'is missing',
        '<meta property="og:image" content="https://example.org/a.png">': 'another server',
    }
    with tempfile.TemporaryDirectory() as folder:
        site = Path(folder)
        for name in (*NEEDED, 'a.png'):
            (site / name).write_text('', encoding='utf-8')
        (site / 'index.html').write_text(good, encoding='utf-8')
        assert faults(site) == [], faults(site)
        for html, words in broken.items():
            (site / 'index.html').write_text(good + html, encoding='utf-8')
            assert any(words in fault for fault in faults(site)), html
        tests = [(address, False) for address in PUBLIC] + [(address + '-copy', True) for address in PUBLIC] + [('someone' + '@' + 'post.test', True)]
        for text, private in tests if program else []:
            (site / 'index.html').write_text(good + text, encoding='utf-8')
            assert bool(private_words(program, site)) == private, text
        (site / 'index.html').write_text(good, encoding='utf-8')
        (site / 'style.css').write_text('p { background: url(no.png) }', encoding='utf-8')
        assert any('is missing' in fault for fault in faults(site)), 'css'
        (site / '404.html').unlink()
        assert '404.html: is missing' in faults(site)
    print(f'self-test: {len(broken) + 2 + (3 if program else 0)} broken pages found, the good one passes' + ('' if program else '. Not tried: private words, which need --private'))


if __name__ == '__main__':
    cli = argparse.ArgumentParser()
    cli.add_argument('--site', type=Path, default=HERE / 'site')
    cli.add_argument('--private', type=Path, metavar='PROGRAM')
    cli.add_argument('--self-test', action='store_true')
    given = cli.parse_args()
    if given.self_test:
        self_test(given.private)
        sys.exit()
    site = given.site.resolve()
    found = faults(site)
    if given.private:
        for folder in [HERE] if HERE in site.parents else [HERE, site]:
            found += private_words(given.private, folder)
    print('\n'.join(found) or 'check: nothing found')
    print('not checked: ' + ('' if given.private else 'private words (they need --private), ') + 'words inside pictures, links to other websites')
    sys.exit(bool(found))
