"""Diff the 3D render against the original 2D icon.

    python icon_diff.py [render.png] [reference.png]

Writes icon_diff_report.png: side-by-side + amplified diff heatmap.
Prints mean abs error overall and per region (ring band / disc / bg).
Reference defaults to icon_star.png; render to icon3d_render.png.
"""
import sys
import numpy as np
from PIL import Image

HERE = __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0]
RENDER = sys.argv[1] if len(sys.argv) > 1 else HERE + "/icon3d_render.png"
REF = sys.argv[2] if len(sys.argv) > 2 else HERE + "/icon_star.png"


def load_rgba(path, size):
    im = Image.open(path).convert("RGBA").resize((size, size), Image.LANCZOS)
    return np.asarray(im).astype(float)


def main():
    S = 512
    a = load_rgba(RENDER, S)
    b = load_rgba(REF, S)

    # composite both over teal so transparent regions compare fairly
    teal = np.array([27.0, 158.0, 158.0])

    def flatten(img):
        alpha = (img[:, :, 3] / 255.0)[:, :, None]
        return img[:, :, :3] * alpha + teal[None, None, :] * (1 - alpha)

    fa, fb = flatten(a), flatten(b)
    diff = np.abs(fa - fb)
    mae = diff.mean()

    # regional breakdown: ring band / disc interior / outer field
    yy, xx = np.mgrid[0:S, 0:S]
    dist = np.sqrt((xx - S / 2) ** 2 + (yy - S / 2) ** 2)
    regions = {
        "outer-field": (dist > 250),
        "ring-band": (dist >= 196) & (dist <= 250),
        "disc": (dist < 196),
        "glyph-core": (dist < 100),
    }
    stats = {name: diff[mask].mean() for name, mask in regions.items()}

    print(f"MAE overall: {mae:.1f}/255")
    for name, v in stats.items():
        print(f"  {name:12s}: {v:.1f}")

    # report image: ref | render | amplified diff
    amp = np.clip(diff.mean(axis=2, keepdims=True) * 5.0, 0, 255)
    heat = np.zeros((S, S, 3))
    heat[:, :, 0] = amp[:, :, 0]           # red = error
    heat[:, :, 2] = np.clip(amp[:, :, 0] * 0.3, 0, 255)
    strip = np.concatenate(
        [fb.astype(np.uint8), fa.astype(np.uint8), heat.astype(np.uint8)], axis=1
    )
    out = Image.fromarray(strip, "RGB")
    report = HERE + "/icon_diff_report.png"
    out.save(report)
    print("report:", report)


if __name__ == "__main__":
    main()
