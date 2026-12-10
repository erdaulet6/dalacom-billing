"""
Launch splash pictures of the subscriber app, built from the originals in design/splash/:
  aul-vertical.png  — the phone composition (the user's vertical photo of the aul)
  aul-panorama.jpg  — the wide composition (the DALACOM panorama), used when the app screen is landscape
Each one becomes AVIF 4:4:4 (sharp edges of roofs, leaves and fences — no colour subsampling) and a WebP fallback.
A larger original can simply replace the file here: run again, nothing else changes (the paths in splash.tsx are in the
original's own pixels — keep the same picture and aspect, or retrace them).
  python scripts/splash-images.py
"""
import io, math, os, sys
sys.stdout.reconfigure(encoding="utf-8")
from PIL import Image, ImageChops, ImageStat

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC, OUT = os.path.join(ROOT, "design", "splash"), os.path.join(ROOT, "public", "app", "img")
JOBS = [  # source, output name, AVIF quality, WebP quality, detail crops to compare (x0, y0, x1, y1 in the source)
    ("aul-vertical.png", "splash-v", 88, 95, {"крыша": (60, 890, 430, 1040), "листва": (680, 520, 900, 800), "забор": (0, 1150, 480, 1300)}),
    ("aul-panorama.jpg", "splash-h", 86, 93, {"крыши": (1150, 420, 1550, 520), "деревья": (1700, 380, 2000, 520), "дорога": (1150, 520, 1550, 724)}),
]

def psnr(a, b):
    mse = sum(x * x for x in ImageStat.Stat(ImageChops.difference(a, b)).rms) / 3
    return 99.0 if mse == 0 else 10 * math.log10(255 * 255 / mse)

for src, name, qa, qw, crops in JOBS:
    im = Image.open(os.path.join(SRC, src)).convert("RGB")
    for fmt, ext, kw in (("AVIF", "avif", dict(quality=qa, subsampling="4:4:4", speed=2)), ("WEBP", "webp", dict(quality=qw, method=6))):
        buf = io.BytesIO(); im.save(buf, fmt, **kw); data = buf.getvalue()
        with open(os.path.join(OUT, f"{name}.{ext}"), "wb") as f: f.write(data)
        back = Image.open(io.BytesIO(data)).convert("RGB")
        report = "  ".join(f"{k} {psnr(im.crop(c), back.crop(c)):.1f} дБ" for k, c in crops.items())
        print(f"{name}.{ext}: {im.width}×{im.height}, {len(data) // 1024} КБ · {report}")
sys.exit(0)
