"""Makes every Utilis icon size from one source picture (tools/utilis-icon-source.png).

Run from the app folder:  python3 tools/make_icons.py
To change the icon, replace utilis-icon-source.png with a new square picture and run this again.
"""
import os
from PIL import Image

here = os.path.dirname(os.path.abspath(__file__))
app = os.path.join(here, "..")
src = Image.open(os.path.join(here, "utilis-icon-source.png")).convert("RGB")
BG = src.getpixel((5, 5))                    # the picture's own background colour, for padding


def sized(size, pad=1.0):
    """The picture at `size` pixels; pad < 1 shrinks it onto a background of the same colour."""
    inner = round(size * pad)
    img = Image.new("RGB", (size, size), BG)
    img.paste(src.resize((inner, inner), Image.LANCZOS), ((size - inner) // 2,) * 2)
    return img


sized(512).save(os.path.join(app, "icons", "icon-512.png"))
sized(192).save(os.path.join(app, "icons", "icon-192.png"))
sized(180).save(os.path.join(app, "icons", "apple-touch-icon.png"))
# Android crops "maskable" icons to a circle or squircle, keeping only the middle 80%: shrink a
# little so the orange ring is never cut off
sized(512, 0.88).save(os.path.join(app, "icons", "icon-maskable-512.png"))
sized(32).save(os.path.join(app, "icons", "favicon-32.png"))
sized(64).save(os.path.join(app, "favicon.ico"), sizes=[(16, 16), (32, 32)])
print("icons written")
