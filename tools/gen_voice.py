#!/usr/bin/env python3
"""Генерує офлайн-пакет голосових підказок українською синтезатором Piper.

  1. node tools/collect_phrases.js            -> tools/phrases.json (усі фрагменти підказок)
  2. python3 tools/gen_voice.py <piper> <uk_UA-ukrainian_tts-medium.onnx> [speaker_id]
     -> audio/*.wav + js/voice-pack.js

Piper: https://github.com/rhasspy/piper (MIT), голос: rhasspy/piper-voices, uk_UA/ukrainian_tts.
"""
import sys, json, os, hashlib, subprocess
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
piper, model = sys.argv[1], sys.argv[2]
speaker = sys.argv[3] if len(sys.argv) > 3 else None
phrases = json.load(open(os.path.join(ROOT, 'tools', 'phrases.json'), encoding='utf-8'))
out = os.path.join(ROOT, 'audio'); os.makedirs(out, exist_ok=True)
files, lines = {}, []
for p in phrases:
    name = hashlib.sha1(p.encode('utf-8')).hexdigest()[:12] + '.wav'
    files[p] = name
    if not os.path.exists(os.path.join(out, name)):
        rec = {'text': p, 'output_file': os.path.join(out, name)}
        if speaker is not None: rec['speaker_id'] = int(speaker)
        lines.append(json.dumps(rec, ensure_ascii=False))
if lines:
    print('синтез', len(lines), 'фраз…')
    subprocess.run([piper, '-m', model, '--json-input', '--sentence_silence', '0.05'], input='\n'.join(lines) + '\n',
                   text=True, check=True, stdout=subprocess.DEVNULL)
missing = [p for p, f in files.items() if not os.path.exists(os.path.join(out, f))]
for p in missing: files.pop(p)
with open(os.path.join(ROOT, 'js', 'voice-pack.js'), 'w', encoding='utf-8') as f:
    f.write('/* Згенеровано tools/gen_voice.py (Piper, uk_UA). */\nwindow.SP_VOICE_PACK=' +
            json.dumps({'base': 'audio/', 'files': files}, ensure_ascii=False) + ';\n')
print('готово:', len(files), 'фраз; пропущено', len(missing))
