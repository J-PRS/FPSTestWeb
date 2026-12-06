# Batch5 machinegun variation ranking - scan every machinegun flac in the
# audiogen batch and rank for chaingun-crack suitability:
#   attack_ms   - how early the peak hits (cracks must peak near t=0)
#   onset0      - spectral flux at the very start: true transient strength
#   sub%        - sub-150hz energy share (high = cinematic boom, disqualified)
#   tail@135ms  - level at the overlap offset, dB below peak
# Output: ranked table + best-variation-per-family verdict.
import glob, os
import numpy as np
import soundfile as sf
import librosa

BATCH = r'D:\STUFF\[AUDIOGEN]\Batch5'

rows = []
for f in sorted(os.path.join(BATCH, b) for b in os.listdir(BATCH) if b.endswith(".flac")):
    base = os.path.basename(f)
    if 'machinegun' not in base and 'autocannon' not in base:
        continue
    x, sr = sf.read(f, dtype='float32')
    if x.ndim > 1:
        x = x.mean(axis=1)
    rms = librosa.feature.rms(y=x, frame_length=1024, hop_length=256)[0]
    times = librosa.frames_to_time(np.arange(len(rms)), sr=sr, hop_length=256)
    peak_i = int(np.argmax(rms))
    peak = rms[peak_i] or 1e-9
    attack_ms = times[peak_i] * 1000
    # transient at the very start: rms of first 15ms vs peak
    i15 = int(np.argmin(np.abs(times - 0.015)))
    onset0 = 20 * np.log10((rms[:max(i15, 1)].max() + 1e-9) / peak)
    # tail at 135ms after peak
    it = int(np.argmin(np.abs(times - (times[peak_i] + 0.135))))
    tail = 20 * np.log10((rms[it] + 1e-9) / peak)
    # band shares
    spec = np.abs(np.fft.rfft(x[:int(0.2 * sr)]))  # first 200ms = the useful part
    freqs = np.fft.rfftfreq(len(x[:int(0.2 * sr)]), 1 / sr)
    total = float((spec ** 2).sum()) or 1.0
    sub = float((spec[freqs < 150] ** 2).sum()) / total * 100
    crack = float((spec[(freqs >= 2000) & (freqs < 10000)] ** 2).sum()) / total * 100
    # family + variation from filename: ..._<var>_<hash>.flac
    stem = base[:-5]
    parts = stem.rsplit('_', 2)
    fam, var = parts[0], parts[1]
    rows.append(dict(fam=fam, var=var, attack=attack_ms, onset0=onset0,
                     tail=tail, sub=sub, crack=crack, file=f))

# score: early attack, strong onset, low sub, fast-decaying tail, crack energy
for r in rows:
    r['score'] = (-r['attack'] * 0.1 + r['onset0'] * 0.5 - r['sub'] * 0.4
                  + r['tail'] * 0.3 + r['crack'] * 0.5)

rows.sort(key=lambda r: -r['score'])
print(f"{'family (truncated)':<52} {'v':>2} {'atk':>4} {'ons0':>6} {'tail':>6} {'sub%':>5} {'crack%':>6} {'score':>6}")
for r in rows:
    fam = r['fam'].replace('g_scifi-', '').replace('-one-shot-powerful-impact-loud-sound-effect', '').replace('-high-quality', '')[:50]
    print(f"{fam:<52} {r['var']:>2} {r['attack']:>4.0f} {r['onset0']:>6.1f} {r['tail']:>6.1f} {r['sub']:>5.0f} {r['crack']:>6.0f} {r['score']:>6.1f}")

print('\nbest per family:')
seen = set()
for r in rows:
    if r['fam'] in seen:
        continue
    seen.add(r['fam'])
    print(f"  {os.path.basename(r['file'])}")
