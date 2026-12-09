import json, math
from collections import defaultdict
data = json.load(open('C:/TEMP/_WEB/smooth_probe_rows2.json'))
rows = data['runA']['rows']
print('rows with rendered present:', sum(1 for r in rows if r.get('hasRendered')), '/', len(rows))
ros = [math.sqrt((r.get('rox') or 0)**2+(r.get('roy') or 0)**2+(r.get('roz') or 0)**2) for r in rows if r.get('rox') is not None]
if ros:
    ros.sort()
    print('renderOffset magnitude: p50=%.3fm p95=%.3fm max=%.3fm nonzero=%d/%d' % (ros[len(ros)//2], ros[int(len(ros)*.95)], ros[-1], sum(1 for x in ros if x>0.01), len(ros)))
else:
    print('no renderOffset rows at all')

objs = defaultdict(list)
for r in rows:
    objs[r['uid']].append(r)

def space_analysis(rs, coord):
    vs = []
    rsort = sorted(rs, key=lambda r: r['t'])
    for a,b in zip(rsort, rsort[1:]):
        dt = (b['t']-a['t'])/1000.0
        if not (0.008 < dt < 0.045): continue
        if coord=='rendered':
            if a.get('rx') is None or b.get('rx') is None: continue
            v = ((b['rx']-a['rx'])/dt, (b['ry']-a['ry'])/dt, (b['rz']-a['rz'])/dt)
        else:
            v = ((b['x']-a['x'])/dt, (b['y']-a['y'])/dt, (b['z']-a['z'])/dt)
        vs.append((v, b.get('age')))
    out = []
    for (v1,a1),(v2,a2) in zip(vs, vs[1:]):
        s1 = math.sqrt(sum(x*x for x in v1)); s2 = math.sqrt(sum(x*x for x in v2))
        if s1 < 20 or s2 < 20: continue
        dot = max(-1,min(1,sum(x*y for x,y in zip(v1,v2))/(s1*s2)))
        ddeg = math.degrees(math.acos(dot))
        out.append((ddeg, a2, s1, s2))
    return out

print()
for uid, rs in sorted(objs.items()):
    if len(rs) < 20: continue
    meta = rs[-1]
    kind = 'own' if meta.get('id') else 'wire'
    dp = space_analysis(rs, 'pos')
    dr = space_analysis(rs, 'rendered')
    def stat(dd):
        if not dd: return (0,0,[])
        xs = sorted(d[0] for d in dd)
        jerks = [d for d in dd if d[0] > 3]
        return (round(xs[int(len(xs)*.95)],2), round(max(xs),1), jerks)
    p95p, mxp, jp = stat(dp)
    p95r, mxr, jr = stat(dr)
    print('uid%-4d %-5s pos: p95=%s max=%s jerks=%d | rendered: p95=%s max=%s jerks=%d' % (uid, kind, p95p, mxp, len(jp), p95r, mxr, len(jr)))
    for d,a,s1,s2 in jp[:3]:
        print('   POS-JERK age=%s ddeg=%s speed %d->%d' % (round(a or -1,2), round(d,1), round(s1), round(s2)))
    for d,a,s1,s2 in jr[:3]:
        print('   REND-JERK age=%s ddeg=%s speed %d->%d' % (round(a or -1,2), round(d,1), round(s1), round(s2)))
