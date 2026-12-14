"""Generates the RUAVO navigation voice clips (public/voices/<folder>/<id>.mp3).

Engine: Kokoro 82M (Apache 2.0) through kokoro-onnx. Model files:
  https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0
  (kokoro-v1.0.onnx and voices-v1.0.bin)
Usage:
  pip install kokoro-onnx soundfile   # ffmpeg must be on PATH
  npx tsx scripts/voice-clip-catalog.ts > /tmp/catalog.json
  python scripts/generate-voice-clips.py /tmp/catalog.json MODEL_DIR public/voices/dora pf_dora
  python scripts/generate-voice-clips.py /tmp/catalog.json MODEL_DIR public/voices/alex pm_alex
"""
import json, os, subprocess, sys, tempfile
import soundfile as sf
from kokoro_onnx import Kokoro

catalog_path, model_dir, out_dir, voice = sys.argv[1:5]
kokoro = Kokoro(os.path.join(model_dir, 'kokoro-v1.0.onnx'), os.path.join(model_dir, 'voices-v1.0.bin'))
catalog = json.load(open(catalog_path, encoding='utf-8'))
os.makedirs(out_dir, exist_ok=True)
for clip_id, text in catalog.items():
    samples, rate = kokoro.create(text, voice=voice, speed=1.0, lang='pt-br')
    with tempfile.NamedTemporaryFile(suffix='.wav') as wav:
        sf.write(wav.name, samples, rate)
        # Trim silence, normalise loudness, mono 24 kHz 40 kbps keeps the whole set under 1 MB.
        subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', wav.name, '-af',
                        'silenceremove=start_periods=1:start_threshold=-50dB,areverse,'
                        'silenceremove=start_periods=1:start_threshold=-50dB,areverse,'
                        'loudnorm=I=-16:TP=-1.5:LRA=11,aresample=24000',
                        '-ac', '1', '-b:a', '40k', os.path.join(out_dir, clip_id + '.mp3')], check=True)
    print(clip_id, text)
json.dump(sorted(catalog), open(os.path.join(out_dir, 'clips.json'), 'w'))
