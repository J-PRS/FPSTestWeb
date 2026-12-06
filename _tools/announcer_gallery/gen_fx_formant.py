# Formant-aware + no-pitch announcer variants (femme / ut / hive), rendered
# over every base in raw/. Complements gen_announcer.py's naive-pitch chains:
# naive PitchShift drags formants down with f0, which is why female booth/demon
# reads as a man doing a voice. femme uses pyworld to move f0 and the spectral
# envelope independently; ut keeps natural pitch (classic UT female announcer
# shape); hive stacks detuned copies instead of shifting.
# Run: C:\Python311\python.exe gen_fx_formant.py   then  node gen_manifest.mjs
import glob, os
import numpy as np
import soundfile as sf

ROOT = os.path.dirname(os.path.abspath(__file__))
RAW = os.path.join(ROOT, 'raw')
OUT = os.path.join(ROOT, 'out')


def world_shift(samples, sr, pitch_semi, formant_semi):
    import pyworld as pw
    x = samples.astype(np.float64)
    f0, t = pw.harvest(x, sr)
    sp = pw.cheaptrick(x, f0, t, sr)
    ap = pw.d4c(x, f0, t, sr)
    f0 = f0 * 2 ** (pitch_semi / 12)
    ratio = 2 ** (formant_semi / 12)
    if ratio != 1.0:
        n_bins = sp.shape[1]
        freqs = np.linspace(0, sr / 2, n_bins)
        src = np.clip(freqs / ratio, 0, sr / 2)
        for i in range(sp.shape[0]):
            sp[i] = np.interp(src, freqs, sp[i])
    return pw.synthesize(f0, sp, ap, sr).astype(np.float32)


def finish(samples, sr, board):
    from pedalboard import Pedalboard
    out = board(samples, sr)
    peak = float(np.abs(out).max()) or 1.0
    return out / peak * 0.95


def main():
    from pedalboard import (Pedalboard, PitchShift, Reverb, Compressor,
                            Distortion, Gain, Limiter, Chorus, Delay)

    booth_tail = Pedalboard([
        Reverb(room_size=0.55, wet_level=0.30, dry_level=0.8),
        Compressor(threshold_db=-18, ratio=6), Gain(gain_db=3), Limiter(threshold_db=-1.5),
    ])
    ut_board = Pedalboard([
        Compressor(threshold_db=-16, ratio=5), Distortion(drive_db=6),
        Reverb(room_size=0.5, wet_level=0.25, dry_level=0.85),
        Gain(gain_db=2), Limiter(threshold_db=-1.5),
    ])
    hive_tail = Pedalboard([
        Chorus(rate_hz=1.4, depth=0.3, mix=0.35),
        Reverb(room_size=0.8, wet_level=0.4, dry_level=0.75, damping=0.4),
        Compressor(threshold_db=-18, ratio=4), Limiter(threshold_db=-1.5),
    ])
    detune_up = Pedalboard([PitchShift(semitones=0.2)])
    detune_dn = Pedalboard([PitchShift(semitones=-0.2)])

    for rawdir in sorted(os.listdir(RAW)):
        files = sorted(glob.glob(os.path.join(RAW, rawdir, '*.wav')) +
                       glob.glob(os.path.join(RAW, rawdir, '*.mp3')))
        if not files:
            continue
        for f in files:
            try:
                samples, sr = sf.read(f, dtype='float32')
            except Exception as e:
                print('skip unreadable', f, e)
                continue
            if samples.ndim > 1:
                samples = samples.mean(axis=1)
            stem = os.path.splitext(os.path.basename(f))[0]
            jobs = {
                # deeper but still female-shaped: f0 -3st, formants only -1st
                'femme': finish(world_shift(samples, sr, -3, -1), sr, booth_tail),
                # natural pitch, authority from comp+plate+saturation alone
                'ut': finish(samples, sr, ut_board),
            }
            # hive: dry + two barely-detuned copies, no net pitch movement
            up = detune_up(samples, sr)
            dn = detune_dn(samples, sr)
            n = min(len(samples), len(up), len(dn))
            jobs['hive'] = finish((samples[:n] + 0.5 * up[:n] + 0.5 * dn[:n]) / 2.0, sr, hive_tail)
            for name, audio in jobs.items():
                d = os.path.join(OUT, f'{rawdir}-{name}')
                os.makedirs(d, exist_ok=True)
                sf.write(os.path.join(d, stem + '.wav'), audio, sr)
        print('done', rawdir)
    print('ALL DONE - now run: node gen_manifest.mjs')


if __name__ == '__main__':
    main()
