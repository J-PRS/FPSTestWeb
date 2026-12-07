"""Juice pass over the flat icon (backup: icon_star_flat_backup.png).

Shape discipline: the glyph is redrawn with the EXACT geometry of the
original generator (icon.py params) - the silhouette cannot drift.

Juice:
1. glyph body: icy cyan with a soft vertical light (lighter crown)
2. inner core: the SAME composite shape scaled down, white-hot - a
   nested star, not a radial blob, so the energy has the brand's shape
3. halo: soft cyan glow bleeding into the black disc
4. ring bevel: bright rim at the ring's inner edge + directional light
   (lit top-left, shaded bottom-right) - the flat pipe gets dimension

    python icon_juice.py            # writes icon_star.png in place + proof
"""
import math
import sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

HERE = __file__.rsplit("\\", 1)[0].rsplit("/", 1)[0]
SRC = HERE + "/icon_star_flat_backup.png"
OUT = sys.argv[1] if len(sys.argv) > 1 else HERE + "/icon_star.png"

# original generator params (icon.py) - the silhouette spec
DISC = (26, 26, 26)
DISC_R = 196
X_LEN, X_T = 290, 58
STAR_OUT, STAR_IN = 170, 40

SS = 4          # supersample factor for the glyph layer
CORE_SCALE = 0.58   # nested hot core, fraction of the full glyph

ICY = (178, 222, 236)      # glyph body
ICY_HI = (214, 242, 250)   # crown light
HOT = (255, 255, 255)      # inner core
GLOW = (90, 200, 255)


def draw_glyph(size: int, cx: float, cy: float, scale: float, color, out) -> None:
    """The exact original composite shape: rounded-X bars + heraldic star,
    scaled about the center. Drawn into `out` (an RGBA image sized `size`)."""
    d = ImageDraw.Draw(out)
    xlen, xt = X_LEN * scale, X_T * scale
    for ang in (45, 135):
        bar = Image.new("RGBA", (max(4, int(xlen)), max(2, int(xt))), (0, 0, 0, 0))
        ImageDraw.Draw(bar).rounded_rectangle(
            [0, 0, bar.width - 1, bar.height - 1], radius=max(1, int(xt // 5)), fill=color + (255,))
        rot = bar.rotate(ang, expand=True, resample=Image.BICUBIC)
        out.alpha_composite(rot, (int(cx - rot.width / 2), int(cy - rot.height / 2)))
    so, si = STAR_OUT * scale, STAR_IN * scale
    pts = [(cx + (so if i % 2 == 0 else si) * math.sin(math.radians(45 * i)),
            cy - (so if i % 2 == 0 else si) * math.cos(math.radians(45 * i)))
           for i in range(8)]
    d.polygon(pts, fill=color + (255,))


def main():
    base = Image.open(SRC).convert("RGBA")
    S = base.width
    cx = cy = S / 2

    # flatten the disc (erase the flat glyph, keep ring+shadow+teal) - same
    # move the original generator makes before stamping
    a = np.asarray(base).astype(float)
    yy, xx = np.mgrid[0:S, 0:S]
    dist = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2)
    in_disc = dist < DISC_R
    for c, v in enumerate(DISC):
        a[:, :, c][in_disc] = v
    base = Image.fromarray(a.astype(np.uint8), "RGBA")

    # --- ring bevel -------------------------------------------------------
    arr = np.asarray(base).astype(float)
    rgb = arr[:, :, :3]
    # ring mask: blue-ish pixels in the annulus just outside the disc
    ring = (dist >= DISC_R) & (dist < 255) & (arr[:, :, 2] > arr[:, :, 0] + 30) & (arr[:, :, 3] > 0)
    # inner-edge brightness: strong at the disc boundary, gone by mid-ring
    inner_k = np.clip(1 - (dist - DISC_R) / 46, 0, 1) ** 1.6 * ring
    norm0 = np.maximum(dist, 1)
    rim_dir = np.clip((-(xx - cx) - (yy - cy)) / norm0 * 0.5 + 0.55, 0, 1.05)
    rgb[:] = np.clip(rgb + (inner_k * rim_dir)[:, :, None] * np.array([64, 96, 128]), 0, 255)
    # directional light: lit top-left, shaded bottom-right (classic emboss)
    norm = np.maximum(dist, 1)
    dirn = (-(xx - cx) - (yy - cy)) / norm      # +1 at top-left, -1 bottom-right
    dk = ring * dirn * 0.5
    lit = np.clip(dk, 0, 1) * 0.22
    shade = np.clip(-dk, 0, 1) * 0.28
    rgb[:] = np.clip(rgb * (1 + lit[:, :, None]) * (1 - shade[:, :, None]), 0, 255)
    base = Image.fromarray(np.dstack([rgb, arr[:, :, 3]]).astype(np.uint8), "RGBA")

    # --- glyph, supersampled ----------------------------------------------
    big = S * SS

    bcx = bcy = big / 2

    # halo: the full silhouette blurred, additive into the disc
    halo_layer = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw_glyph(big, bcx, bcy, SS, GLOW, halo_layer)
    halo = halo_layer.filter(ImageFilter.GaussianBlur(9 * SS)).resize((S, S), Image.LANCZOS)
    base_arr = np.asarray(base).astype(float)
    ha = np.asarray(halo).astype(float) / 255
    glowk = (ha[:, :, 3] ** 1.4) * 0.5
    base_arr[:, :, :3] = np.clip(base_arr[:, :, :3] + glowk[:, :, None] * np.array(GLOW), 0, 255)
    base = Image.fromarray(base_arr.astype(np.uint8), "RGBA")

    # glyph body: flat ice - the hot core carries all the energy; a
    # gradient on the body bands visibly across the thin arms.
    glyph_layer = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw_glyph(big, bcx, bcy, SS, ICY, glyph_layer)

    # hot inner core: the same shape, narrower - nested, white-hot with a
    # breath of cyan at its own extremities so it isn't a dead white hole
    core_layer = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw_glyph(big, bcx, bcy, SS * CORE_SCALE, HOT, core_layer)
    core_small = core_layer  # same canvas - already scaled about center
    glyph_layer.alpha_composite(core_small)

    glyph = glyph_layer.resize((S, S), Image.LANCZOS)
    base.alpha_composite(glyph)

    base.save(OUT)

    # proof: 64 / 32 / 16 px side by side
    proof = Image.new("RGBA", (192, 64), (40, 40, 40, 255))
    for i, sz in enumerate((64, 32, 16)):
        small = base.resize((sz, sz), Image.LANCZOS).resize((64, 64), Image.NEAREST)
        proof.paste(small, (i * 64, 0), small)
    proof.save(HERE + "/icon_juice_proof.png")
    print(OUT)


if __name__ == "__main__":
    main()
