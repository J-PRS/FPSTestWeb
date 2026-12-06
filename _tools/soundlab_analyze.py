# soundlab analyzer - objective audition of weapon one-shot candidates.
# I cannot listen, but I can measure and I can read spectrogram PNGs:
#   report per sample: attack time, band-energy distribution, tail level at
#   the chaingun's refire offsets (90/135/180ms), spectral centroid.
#   burst simulation: mix N shots at the real fire interval applying the
#   recipe (rate/lpf/cut/delay/gain), then measure what accumulates - bed
#   rise + transient contrast, the fatigue question answered objectively.
# Run: C:\Python313\python.exe soundlab_analyze.py
# Output: _tools/soundlab_report/*.png + printed metric table.
import os
import numpy as np
import soundfile as sf
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import librosa

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'soundlab_report')
os.makedirs(OUT, exist_ok=True)
SFX = os.path.join(HERE, '..', 'client', 'public', 'sfx')

SAMPLES = ['shot_chaingun', 'lab_mg_meaty', 'lab_mg_low', 'lab_mg_autocannon',
           'lab_mg_fast', 'lab_mg_standard', 'lab_mg_explosive']

BANDS = [('sub', 0, 150), ('punch', 150, 550), ('lowmid', 550, 2000),
         ('harsh', 2000, 6000), ('crisp', 8000, 24000)]

INTERVAL = 0.09  # chaingun refire, seconds


def load(name):
    x, sr = sf.read(os.path.join(SFX, name + '.ogg'), dtype='float32')
    if x.ndim > 1:
        x = x.mean(axis=1)
    return x, sr


def band_split(x, sr):
    f = np.abs(np.fft.rfft(x))
    freqs = np.fft.rfftfreq(len(x), 1 / sr)
    total = float((f ** 2).sum()) or 1.0
    out = {}
    for label, lo, hi in BANDS:
        mask = (freqs >= lo) & (freqs < hi)
        out[label] = float((f[mask] ** 2).sum()) / total * 100
    return out


def metrics(name, x, sr):
    rms = librosa.feature.rms(y=x, frame_length=2048, hop_length=256)[0]
    times = librosa.frames_to_time(np.arange(len(rms)), sr=sr, hop_length=256)
    peak_i = int(np.argmax(rms))
    attack_ms = times[peak_i] * 1000
    peak = rms[peak_i] or 1e-9
    # tail level (dB below peak) at refire-relevant offsets after the peak
    tail = {}
    for off in (0.09, 0.135, 0.18):
        t = times[peak_i] + off
        i = int(np.argmin(np.abs(times - t)))
        tail[off] = 20 * np.log10((rms[i] + 1e-9) / peak)
    cent = float(np.mean(librosa.feature.spectral_centroid(y=x, sr=sr)))
    return attack_ms, tail, cent, band_split(x, sr)


def spectrogram(name, x, sr, title):
    plt.figure(figsize=(10, 5))
    S = librosa.amplitude_to_db(np.abs(librosa.stft(x, n_fft=2048, hop_length=256)), ref=np.max)
    librosa.display.specshow(S, sr=sr, hop_length=256, x_axis='time', y_axis='log', cmap='magma')
    plt.colorbar(format='%+2.0f dB')
    plt.ylim(40, 24000)
    plt.title(title)
    plt.tight_layout()
    p = os.path.join(OUT, name + '.png')
    plt.savefig(p, dpi=90)
    plt.close()
    return p


def rate_shift(x, rate):
    if rate == 1:
        return x
    n = int(len(x) / rate)
    return np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x).astype(np.float32)


def lowpass(x, sr, cutoff):
    from scipy.signal import butter, sosfilt
    sos = butter(2, cutoff, 'lowpass', fs=sr, output='sos')
    return sosfilt(sos, x).astype(np.float32)


def cut_fade(x, sr, cut):
    n = int(cut * sr)
    if len(x) <= n:
        return x
    fade = int(0.03 * sr)
    y = x[:n].copy()
    y[-fade:] *= np.linspace(1, 0, fade)
    return y


def simulate_burst(recipe, interval=INTERVAL, shots=20, jitter=0.3, seed=1):
    """recipe rows mirror the game: [name, gain, rate, lpf, cutAfter, delay]"""
    rng = np.random.default_rng(seed)
    sr = 44100
    dur = interval * shots + 1.0
    mix = np.zeros(int(dur * sr), dtype=np.float32)
    cache = {}
    for s in range(shots):
        t0 = s * interval
        for row in recipe:
            name, gain = row[0], row[1]
            rate = row[2] if len(row) > 2 and row[2] else 1
            lpf = row[3] if len(row) > 3 else None
            cut = row[4] if len(row) > 4 else None
            delay = row[5] if len(row) > 5 else 0
            prob = row[6] if len(row) > 6 else None
            if prob is not None and rng.random() > prob:
                continue
            if name not in cache:
                cache[name] = load(name)
            x0, sr0 = cache[name]
            if sr0 != sr:  # cheap resample path - sources are 44.1k in practice
                x0 = np.interp(np.linspace(0, len(x0) - 1, int(len(x0) * sr / sr0)),
                               np.arange(len(x0)), x0).astype(np.float32)
            jr = rate * (1 + (rng.random() - 0.5) * jitter)
            jg = gain * (1 + (rng.random() - 0.5) * jitter * 0.6)
            y = rate_shift(x0, jr)
            if lpf:
                y = lowpass(y, sr, lpf)
            if cut:
                y = cut_fade(y, sr, cut)
            start = int((t0 + delay) * sr)
            end = min(len(mix), start + len(y))
            mix[start:end] += y[:end - start] * jg
    peak = float(np.abs(mix).max()) or 1.0
    return mix / peak, sr


def burst_metrics(mix, sr, shots, interval):
    # transient contrast: rms in a 10ms window after each onset vs the 40ms
    # window before it (the bed the crack pops out of)
    rms = librosa.feature.rms(y=mix, frame_length=512, hop_length=128)[0]
    times = librosa.frames_to_time(np.arange(len(rms)), sr=sr, hop_length=128)
    contrasts = []
    for s in range(3, shots):  # skip warmup - steady state is what matters
        t = s * interval
        i_on = int(np.argmin(np.abs(times - (t + 0.015))))
        pre = times < (t - 0.005)
        pre &= times > (t - 0.06)
        bed = float(rms[pre].mean()) if pre.any() else 1e-9
        contrasts.append(20 * np.log10((rms[i_on] + 1e-9) / (bed + 1e-9)))
    return float(np.mean(contrasts))


if __name__ == '__main__':
    print(f"{'sample':<20} {'attack ms':>9} {'tail@90':>8} {'@135':>6} {'@180':>6} {'centroid':>8}  bands% sub/punch/lowmid/harsh/crisp")
    for name in SAMPLES:
        x, sr = load(name)
        atk, tail, cent, bands = metrics(name, x, sr)
        spectrogram(name, x, sr, name)
        print(f"{name:<20} {atk:>9.0f} {tail[0.09]:>8.1f} {tail[0.135]:>6.1f} {tail[0.18]:>6.1f} {cent:>8.0f}  "
              + '/'.join(f"{bands[b[0]]:.0f}" for b in BANDS))

    # burst sim of the current in-game recipe vs a lab candidate
    current = [['shot_chaingun', 0.9, 1, None, 0.075, 0],
               ['punch', 0.7, 0.55, 550, 0.09, 0],
               ['hg_tick', 0.18, 1.6, 3000, 0.03, 0]]
    staggered = [['hg_tick', 0.25, 1.6, 3000, 0.03, 0],
                 ['shot_chaingun', 0.85, 1, None, 0.07, 0.010],
                 ['punch', 0.7, 0.55, 550, 0.09, 0.018]]
    meaty = [['hg_tick', 0.25, 1.6, 3000, 0.03, 0],
             ['lab_mg_meaty', 0.9, 1, None, 0.12, 0.010],
             ['punch', 0.6, 0.55, 500, 0.09, 0.018]]
    sharp_full = [['hg_tick', 0.25, 1.6, 3000, 0.03, 0],
                  ['lab_mg_sharp', 0.9, 1, None, 0.11, 0.010],
                  ['punch', 0.7, 0.55, 500, 0.09, 0.018]]
    sharp_p40 = [['hg_tick', 0.25, 1.6, 3000, 0.03, 0],
                 ['lab_mg_sharp', 0.9, 1, None, 0.11, 0.010],
                 ['punch', 0.7, 0.55, 500, 0.09, 0.018, 0.4]]
    stag_p40 = [['hg_tick', 0.25, 1.6, 3000, 0.03, 0],
                ['shot_chaingun', 0.85, 1, None, 0.07, 0.010],
                ['punch', 0.7, 0.55, 550, 0.09, 0.018, 0.4]]
    print()
    for label, recipe in [('current', current), ('staggered', staggered), ('meaty', meaty),
                          ('sharp_full', sharp_full), ('sharp_punch40', sharp_p40), ('stag_punch40', stag_p40)]:
        mix, sr = simulate_burst(recipe)
        c = burst_metrics(mix, sr, 20, INTERVAL)
        sf.write(os.path.join(OUT, 'burst_' + label + '.wav'), mix, sr)
        spectrogram('burst_' + label, mix, sr, 'burst x20 @90ms - ' + label)
        print(f"burst/{label:<12} transient-over-bed contrast: {c:.1f} dB")
    print('\nreport in', OUT)
