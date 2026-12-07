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
SRC = HERE + "/icon_star_old2_v2.png"   # beveled-ring art - the pipe shading rides the base image
OUT = sys.argv[1] if len(sys.argv) > 1 else HERE + "/icon_star.png"

# original generator params (icon.py) - the silhouette spec
DISC = (17, 18, 18)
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
    # reverse-core disc: darkest at the center behind the hot glyph,
    # easing back to the rim tone so the ring seam stays invisible.
    ramp_t = np.clip(dist / (DISC_R * 0.85), 0, 1) ** 0.8
    CORE_DARK = np.array([3, 4, 4], dtype=float)
    rim = np.array(DISC, dtype=float)
    disc_col = CORE_DARK[None, None, :] * (1 - ramp_t[:, :, None]) + rim[None, None, :] * ramp_t[:, :, None]
    # SDF antialiasing: dist IS the signed distance field of the disc
    # circle - coverage is a linearstep over ~1.2px across the boundary
    # instead of a binary step (the stair-stepped seam). Textbook SDF AA.
    cover = np.clip((DISC_R - dist) / 1.2 + 0.5, 0, 1)[:, :, None]
    a[:, :, :3] = a[:, :, :3] * (1 - cover) + disc_col * cover
    base = Image.fromarray(a.astype(np.uint8), "RGBA")

    # (ring bevel lives in the base art now - v2 carries the torus shading)

    # --- long-shadow surgery --------------------------------------------------
    # The flat-design diagonal shadow contradicts the dimensional ring. Lift
    # shadowed teal back to the base tone, then lay a soft diffuse contact
    # shadow down-right - consistent with the ring's top-left light.
    arr2 = np.asarray(base).astype(float)
    yy2, xx2 = np.mgrid[0:S, 0:S]
    dist2 = np.sqrt((xx2 - cx) ** 2 + (yy2 - cy) ** 2)
    teal = (dist2 >= 250) & (arr2[:, :, 1] > arr2[:, :, 0] + 30) & (arr2[:, :, 1] > arr2[:, :, 2] + 15) & (arr2[:, :, 3] > 0)
    # base teal = the BRIGHT end of the teal distribution (unshadowed field)
    if teal.any():
        lum = arr2[:, :, :3][teal].sum(-1)
        base_teal = arr2[:, :, :3][teal][lum > np.percentile(lum, 80)].mean(0)
        # background IS flat teal - snap every teal pixel to the base tone
        # instead of partially lifting the shadow (residue reads as mud)
        for c in range(3):
            arr2[:, :, c][teal] = base_teal[c]
        base = Image.fromarray(arr2.astype(np.uint8), "RGBA")
        arr2 = np.asarray(base).astype(float)
        # soft contact shadow: ring silhouette shifted down-right, blurred hard
        ring_mask = ((dist2 < 256) & (arr2[:, :, 3] > 0)).astype(float) * 255
        rm_img = Image.fromarray(ring_mask.astype(np.uint8))
        sh = rm_img.transform((S, S), Image.AFFINE, (1, 0, -7, 0, 1, -9)).filter(ImageFilter.GaussianBlur(12))
        sha = np.asarray(sh).astype(float) / 255 * 0.42
        only_bg = (dist2 >= 250)[:, :, None]
        arr3 = np.asarray(base).astype(float)
        arr3[:, :, :3] = arr3[:, :, :3] * (1 - sha[:, :, None] * only_bg)
        base = Image.fromarray(arr3.astype(np.uint8), "RGBA")

    # --- inner gleam ----------------------------------------------------------
    # The star is a light source inside a bezel - its glow catches the ring's
    # inner wall. White-cyan band, strongest right at the disc boundary,
    # fading outward across the bevel's inner slope.
    arr_g = np.asarray(base).astype(float)
    yyg, xxg = np.mgrid[0:S, 0:S]
    distg = np.sqrt((xxg - cx) ** 2 + (yyg - cy) ** 2)
    ring_g = (distg >= DISC_R) & (distg < 255) & (arr_g[:, :, 3] > 0)
    # reaches across the inner-facing slope of the bevel, not just the wall:
    # the slope faces the centered source, so light falls off with the
    # surface curving away toward the crown - long tail, soft knee
    band = np.clip(1 - (distg - DISC_R) / 40, 0, 1) ** 2.2 * ring_g
    gleam = np.array([225, 246, 255], dtype=float)
    arr_g[:, :, :3] = np.clip(arr_g[:, :, :3] + band[:, :, None] * gleam * 0.34, 0, 255)
    base = Image.fromarray(arr_g.astype(np.uint8), "RGBA")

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
