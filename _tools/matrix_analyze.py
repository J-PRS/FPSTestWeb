"""Matrix harvest analyzer: per-victim-class + per-victim-state conversion stats.
Joins stamp (paint-echo) and confirm events per victim; classifies victim state
at confirm time from the confirm's own fields (vicSpd, vicVel.y, vicWire divergence)."""
import json, sys
from collections import Counter

def vtype(vic):
    if vic.startswith('BOT-'): return 'bot'
    if vic.startswith('player'): return 'player'
    return 'other'

def state_class(e):
    spd = e.get('vicSpd') or 0
    vy = (e.get('vicVel') or {}).get('y') or 0
    if vy > 6: return 'jetting-up'
    if vy < -8: return 'falling'
    if spd > 25: return 'fast'
    if spd > 12: return 'medium'
    return 'slow'

def analyze(path):
    a = json.load(open(path, encoding='utf-8'))
    agg = Counter()
    rgaps = []
    for sh in a['harvest']:
        ev = sh.get('events') or []
        for e in ev:
            k = e.get('kind')
            if k not in ('confirm', 'stamp'): continue
            vic = e.get('victim') or ''
            vt = vtype(vic)
            agg[(k, vt)] += 1
            if k == 'confirm':
                sc = state_class(e)
                agg[('confirm-state', sc)] += 1
                agg[(f'confirm-{vt}-state', sc)] += 1
                # render-vs-wire divergence at confirm
                vp, vw = e.get('vicPos'), e.get('vicWire')
                if vp and vw:
                    import math
                    d = math.dist((vp['x'], vp['y'], vp['z']), (vw['x'], vw['y'], vw['z']))
                    rgaps.append((d, vt, sc))
        # stamps per victim-class state unavailable (stamp events lack vicVel) - v1 uses confirm-side only
    print('== event counts ==')
    for k in sorted(agg):
        print(f'  {k}: {agg[k]}')
    # phantom proxy per victim class: confirms without stamp corroboration is not joinable
    # without shotId on confirms; use stamp/confirm ratio per class instead.
    print()
    print('== stamp/confirm ratio per victim class (paint corroboration) ==')
    for vt in ('bot', 'player'):
        c, s = agg[('confirm', vt)], agg[('stamp', vt)]
        if c: print(f'  {vt}: {s}/{c} = {s/c:.0%}')
    print()
    print('== render-vs-wire divergence at confirm (m) ==')
    if rgaps:
        rgaps.sort()
        import statistics
        ds = [g[0] for g in rgaps]
        print(f'  all: n={len(ds)} p50={ds[len(ds)//2]:.2f} p90={ds[int(len(ds)*0.9)]:.2f} max={ds[-1]:.2f}')
        byvt = {}
        for d, vt, sc in rgaps: byvt.setdefault(vt, []).append(d)
        for vt, arr in byvt.items():
            arr.sort()
            print(f'  {vt}: n={len(arr)} p50={arr[len(arr)//2]:.2f} max={arr[-1]:.2f}')
        bysc = {}
        for d, vt, sc in rgaps: bysc.setdefault(sc, []).append(d)
        print()
        print('== divergence by victim state ==')
        for sc, arr in sorted(bysc.items()):
            arr.sort()
            print(f'  {sc}: n={len(arr)} p50={arr[len(arr)//2]:.2f} max={arr[-1]:.2f}')

if __name__ == '__main__':
    analyze(sys.argv[1])
