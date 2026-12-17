#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p var/translation
cd var/translation
"${PYTHON:-python3.12}" -m venv env
env/bin/pip install ctranslate2==4.9.3 sentencepiece==0.2.3 subword-nmt==0.3.8 sacremoses==0.2.0
for model in en_es-1_0 es_en-1_9; do
  curl -fL --retry 3 "https://argos-net.com/v1/translate-$model.argosmodel" -o "$model.zip"
done
sha256sum -c <<'HASHES'
d698d0ef87ad70d5d184b7fa6965905bf4368f09a2bb9ffb165a79bac96af0c4  en_es-1_0.zip
c54df2b62fceaf54a3ce5d97db6bf56efd7940063329f6778f4212d2acb370d4  es_en-1_9.zip
HASHES
for model in en_es-1_0 es_en-1_9; do env/bin/python -m zipfile -e "$model.zip" .; done
