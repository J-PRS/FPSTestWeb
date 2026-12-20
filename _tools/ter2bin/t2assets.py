"""t2assets - extract authentic base asset placements from T2 .mis files
and patch them into existing ported map specs as `deploys`.

The .mis SimGroups carry the original Dressing: Turret/GeneratorLarge/
SensorLargePulse/StationInventory objects with exact positions - the
layout Dynamix authored. Re-deriving per-map bases by hand is both slow
and wrong; this is ground truth.

Transform matches the porter: x=u*xz, z=v*xz, y=(w-lo)*hs with the same
vertical relief compression the interiors got, so assets stay seated in
whatever interior pocket the original design put them in.

Team assignment: nearest flag base horizontally (T2 .mis doesn't tag
teams on these objects - they're symmetric per-base by construction).

Usage: python _tools/ter2bin/t2assets.py raindance_nef [more names...]
       python _tools/ter2bin/t2assets.py --all
Skips maps whose spec already carries hand-tuned deploys (raindance_nef).
"""
import json
import re
import struct
import sys
import zipfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
BASE = Path(json.load(open(REPO / "_tools/ter2bin/t2porter.json"))["t2_base"])
MAPS = REPO / "maps"

T2_TILE_M = 2048.0
HEIGHT_SCALE_M = 125.0

KINDS = {
    "TurretBaseLarge": "baseturret",
    "SensorLargePulse": "sensor",
    "SensorMediumPulse": "sensor",
    "GeneratorLarge": "generator",
    "StationInventory": "invstation",
    "SentryTurret": "turret",
}
SKIP = {"StationVehiclePad", "FLAG", "RepairPack", "StationVehiclePadInvStation"}


def find_mis(name: str) -> str:
    key = f"missions/{name}.mis".lower()
    for vl2 in sorted(BASE.glob("*.vl2")) + sorted((BASE / "z_mappacks").glob("*.vl2") if (BASE / "z_mappacks").exists() else []):
        z = zipfile.ZipFile(vl2)
        for n in z.namelist():
            if n.lower() == key:
                return z.read(n).decode("latin1")
        # case-insensitive miss - try capitalized variant inside this archive
    raise SystemExit(f"no {name}.mis in any vl2")


def read_terrain_bounds(name: str, mis_text: str = ""):
    """lo relief from the ported terrain.bin is unrecoverable (u8 already
    normalized) - read the .ter directly, same as the porter did."""
    # terrainFile override: twin missions share one terrain (Blastside
    #  flies over Broadside's ground) - honor it like the porter does.
    tf = re.search(r'terrainFile\s*=\s*"([^"]+)"', mis_text) if mis_text else None
    if tf:
        cand = tf.group(1)
        if cand.lower().endswith('.ter'):
            cand = cand[:-4]
        name = cand
    key = f"terrains/{name}.ter".lower()
    for vl2 in sorted(BASE.glob("*.vl2")) + sorted((BASE / "z_mappacks").glob("*.vl2") if (BASE / "z_mappacks").exists() else []):
        z = zipfile.ZipFile(vl2)
        for n in z.namelist():
            if n.lower().endswith(".ter") and name.lower() in n.lower():
                import numpy as np
                raw = z.read(n)
                hm = np.frombuffer(raw, "<u2", 256 * 256, 1).reshape(256, 256) / 32.0
                return float(hm.min()), float(hm.max() - hm.min())
    raise SystemExit(f"no terrain for {name}")


def extract(mis_text: str):
    out = []
    pat = re.compile(r"new (Turret|StaticShape)\(([^)]*)\)\s*\{(.*?)\};", re.S)
    for m in pat.finditer(mis_text):
        objname = m.group(2)
        body = m.group(3)
        db = re.search(r'dataBlock\s*=\s*"([^"]+)"', body)
        p = re.search(r'position\s*=\s*"([^"]+)"', body)
        if not db or not p:
            continue
        datablock = db.group(1)
        if datablock in SKIP:
            continue
        kind = KINDS.get(datablock)
        if not kind:
            continue
        u, v, w = (float(x) for x in p.group(1).split()[:3])
        tagteam = None
        nm = objname.lower()
        if "team1" in nm:
            tagteam = "alpha"
        elif "team2" in nm:
            tagteam = "bravo"
        out.append({"kind": kind, "u": u, "v": v, "w": w, "datablock": datablock, "tagteam": tagteam})
    return out


def patch_spec(name: str):
    spec_path = MAPS / f"{name.lower()}.json"
    if not spec_path.exists():
        print(f"skip {name}: no spec")
        return
    spec = json.loads(spec_path.read_text())
    existing = spec.get("deploys")
    if existing and all(isinstance(d, dict) and "pos" in d for d in existing):
        print(f"skip {name}: hand-tuned deploys already present")
        return
    # tileSize: spec or default 1500
    tile = spec.get("tileSize") or 1500.0
    xz = tile / T2_TILE_M
    hscale = spec.get("heightScale", 1.0)
    mis = find_mis(name)
    lo, relief = read_terrain_bounds(name, mis)
    hs = HEIGHT_SCALE_M * hscale / max(relief, 1e-6)
    assets = extract(mis)
    if not assets:
        print(f"{name}: no assets in mis")
        return
    bases = spec.get("bases", {})
    deploys = []
    for a in assets:
        x = round(a["u"] * xz, 2)
        z = round(a["v"] * xz, 2)
        y = round((a["w"] - lo) * hs, 2)
        team = None
        if bases.get("alpha") and bases.get("bravo"):
            da = (x - bases["alpha"]["x"]) ** 2 + (z - bases["alpha"]["z"]) ** 2
            db = (x - bases["bravo"]["x"]) ** 2 + (z - bases["bravo"]["z"]) ** 2
            team = "alpha" if da < db else "bravo"
        d = {"kind": a["kind"], "pos": {"x": x, "y": y, "z": z}}
        tag = a.get("tagteam")
        if tag:
            team = tag
        if team:
            d["team"] = team
        deploys.append(d)
    spec["deploys"] = deploys
    spec_path.write_text(json.dumps(spec, indent=2) + "\n")
    print(f"{name}: {len(deploys)} deploys ({sorted(set(d['kind'] for d in deploys))})")


def main():
    args = sys.argv[1:]
    if not args or args[0] == "--all":
        names = []
        for p in sorted(MAPS.glob("*.json")):
            s = json.loads(p.read_text())
            if not isinstance(s, dict):
                continue
            if s.get("_t2") or (s.get("terrain") or "").startswith("t2/"):
                names.append(p.stem)
    else:
        names = args
    print(f"patching {len(names)} specs")
    for n in names:
        try:
            patch_spec(n)
        except SystemExit as e:
            print(f"fail {n}: {e}")
        except Exception as e:
            print(f"fail {n}: {type(e).__name__} {e}")


if __name__ == "__main__":
    main()
