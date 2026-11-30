#!/usr/bin/env python3
"""Build a 1200x630 Discord/OG preview JPG from a project's first collage
and stamp static og/twitter meta tags into /<slug>/index.html.

Masters in projects/<slug>/ are never modified. Usage:
  python3 tools/make_og_preview.py              # every project
  python3 tools/make_og_preview.py sandworm-sonic
Called automatically at the end of new_project.py.
"""
import hashlib, json, os, re, sys, html
from PIL import Image, ImageOps

R = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = 'https://hushgazer.github.io'
W, H = 1200, 630
BG = (14, 15, 19)  # brand --bg #0e0f13
PAD = 36
DESC = 'Tap your favourite designs and send your picks to Hush Media Creations.'
BLOCK_RE = re.compile(r'\n?<!-- OG-PREVIEW:BEGIN -->.*?<!-- OG-PREVIEW:END -->\n?', re.S)

def first_collage(cfg):
    collages = cfg.get('collages') or []
    batches = cfg.get('batches') or []
    if batches:
        bid = batches[0].get('id')
        for c in collages:
            if c.get('batch') == bid:
                return c
    return collages[0] if collages else None

def make_image(slug, cfg):
    c = first_collage(cfg)
    if not c:
        raise SystemExit(f'no collages in {slug}')
    src = os.path.join(R, 'projects', slug, c['file'])
    if not os.path.isfile(src):
        raise SystemExit(f'missing first collage: {src}')
    im = Image.open(src)
    im = ImageOps.exif_transpose(im).convert('RGB')
    box = (W - 2 * PAD, H - 2 * PAD)
    fitted = ImageOps.contain(im, box, Image.Resampling.LANCZOS)
    canvas = Image.new('RGB', (W, H), BG)
    canvas.paste(fitted, ((W - fitted.width) // 2, (H - fitted.height) // 2))
    out_dir = os.path.join(R, slug)
    os.makedirs(out_dir, exist_ok=True)
    out = os.path.join(out_dir, 'preview.jpg')
    canvas.save(out, 'JPEG', quality=86, optimize=True, progressive=True)
    return out, canvas.size, os.path.getsize(out)

def preview_ver(slug):
    """Short sha256 of /<slug>/preview.jpg, or None if the file is missing."""
    path = os.path.join(R, slug, 'preview.jpg')
    if not os.path.isfile(path):
        return None
    return hashlib.sha256(open(path, 'rb').read()).hexdigest()[:8]

def og_block(slug, title, ver=None):
    og_title = html.escape(f'{title} · Pick your characters', quote=True)
    desc = html.escape(DESC, quote=True)
    url = f'{BASE}/{slug}/'
    img = f'{url}preview.jpg'
    if ver:
        img += f'?v={ver}'
    alt = html.escape(f'{title} character designs', quote=True)
    return (
        '<!-- OG-PREVIEW:BEGIN -->\n'
        f'<meta property="og:type" content="website">\n'
        f'<meta property="og:url" content="{url}">\n'
        f'<meta property="og:title" content="{og_title}">\n'
        f'<meta property="og:description" content="{desc}">\n'
        f'<meta property="og:image" content="{img}">\n'
        f'<meta property="og:image:width" content="{W}">\n'
        f'<meta property="og:image:height" content="{H}">\n'
        f'<meta property="og:image:type" content="image/jpeg">\n'
        f'<meta property="og:image:alt" content="{alt}">\n'
        f'<meta name="twitter:card" content="summary_large_image">\n'
        f'<meta name="twitter:title" content="{og_title}">\n'
        f'<meta name="twitter:description" content="{desc}">\n'
        f'<meta name="twitter:image" content="{img}">\n'
        '<!-- OG-PREVIEW:END -->\n'
    )

def stamp_html(slug, title):
    path = os.path.join(R, slug, 'index.html')
    if not os.path.isfile(path):
        raise SystemExit(f'missing {path}')
    s = open(path, encoding='utf-8').read()
    block = og_block(slug, title, preview_ver(slug))
    if BLOCK_RE.search(s):
        s = BLOCK_RE.sub('\n' + block, s, count=1)
    elif '</head>' in s:
        s = s.replace('</head>', block + '</head>', 1)
    else:
        raise SystemExit(f'no </head> in {path}')
    # theme-color is already in the template; keep it on the brand background
    if 'name="theme-color"' not in s:
        s = s.replace('</head>', '<meta name="theme-color" content="#0e0f13">\n</head>', 1)
    open(path, 'w', encoding='utf-8').write(s)

def build(slug):
    cfg_path = os.path.join(R, 'projects', slug, 'project.json')
    cfg = json.load(open(cfg_path, encoding='utf-8'))
    title = cfg.get('title') or slug
    out, size, nbytes = make_image(slug, cfg)
    stamp_html(slug, title)
    print(f'{slug}: {os.path.relpath(out, R)} {size[0]}x{size[1]} {nbytes/1024:.0f} KB  title={title}')

def all_slugs():
    slugs = []
    # Every folder with a project.json + a public /<slug>/ page
    for name in sorted(os.listdir(os.path.join(R, 'projects'))):
        if os.path.isfile(os.path.join(R, 'projects', name, 'project.json')) and \
           os.path.isfile(os.path.join(R, name, 'index.html')):
            slugs.append(name)
    return slugs

def refresh_all():
    """Rewrite og/twitter image URLs on every project page from the current preview.jpg.
    Does not regenerate the JPG. Called from inject_gate.py on every publish.
    """
    for slug in all_slugs():
        cfg_path = os.path.join(R, 'projects', slug, 'project.json')
        cfg = json.load(open(cfg_path, encoding='utf-8'))
        title = cfg.get('title') or slug
        stamp_html(slug, title)
        ver = preview_ver(slug) or 'missing'
        print(f'{slug}: og:image preview.jpg?v={ver}')

if __name__ == '__main__':
    args = [a for a in sys.argv[1:] if not a.startswith('-')]
    for slug in args or all_slugs():
        build(slug)
