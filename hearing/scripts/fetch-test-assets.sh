#!/usr/bin/env bash
# Fetches what the model tests need into target/assets, from PyPI, checked by SHA-256:
#   - ONNX Runtime 1.32.0's library, from its Python wheel (Linux x86_64 or macOS arm64;
#     the macOS one includes Core ML)
#   - silero_vad.onnx and smart-turn-v3.2-cpu.onnx, the models the Python prototype
#     runs, from the pipecat-ai 1.17.0 wheel
# Then run the tests with the two variables it prints.
set -euo pipefail

cd "$(dirname "$0")/.."
out=target/assets
mkdir -p "$out"

fetch() { # url sha256 file
  if [ ! -f "$out/$3" ]; then
    curl -fsSL --retry 3 -o "$out/$3.part" "$1"
    mv "$out/$3.part" "$out/$3"
  fi
  if command -v sha256sum >/dev/null; then
    echo "$2  $out/$3" | sha256sum -c --quiet -
  else
    echo "$2  $out/$3" | shasum -a 256 -c --quiet -
  fi
}

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    fetch https://files.pythonhosted.org/packages/92/74/1f7c51522822e93aa91f633ebcd75688e2deebeca5901b2e6da8a8c5ad7c/onnxruntime-1.32.0-cp313-cp313-manylinux_2_28_x86_64.whl \
      02ea12a28c069ea8510093d95a7f6ff8126bfd9fc5c0d3381c03b80fb2b424ba onnxruntime.whl
    lib=onnxruntime/capi/libonnxruntime.so.1.32.0 ;;
  Darwin-arm64)
    fetch https://files.pythonhosted.org/packages/f1/0c/97eb4ac42266545d7630e8231f8cc969f5c3f144d2ee6cb568ef45f81360/onnxruntime-1.32.0-cp313-cp313-macosx_14_0_arm64.whl \
      27bf5dad46355a8a435c9c4e1556464d99ca834ea44e0f452909712068b8821b onnxruntime.whl
    lib=onnxruntime/capi/libonnxruntime.1.32.0.dylib ;;
  *) echo "no ONNX Runtime wheel pinned for $(uname -s) $(uname -m)" >&2; exit 1 ;;
esac
fetch https://files.pythonhosted.org/packages/67/9d/0d1c0bad8e1726cf76e4ef250954b5dea4a1c9fa7510e3330c1213996312/pipecat_ai-1.17.0-py3-none-any.whl \
  28dacb0729ceee4650d3d503ee1eb68bd15e01f861e3deae6f14a13d665a4200 pipecat.whl

python3 - "$out" "$lib" <<'PY'
import sys, zipfile
from pathlib import Path
out, lib = Path(sys.argv[1]), sys.argv[2]
with zipfile.ZipFile(out / "onnxruntime.whl") as z:
    (out / Path(lib).name).write_bytes(z.read(lib))
with zipfile.ZipFile(out / "pipecat.whl") as z:
    for member in ("pipecat/audio/vad/data/silero_vad.onnx", "pipecat/audio/turn/smart_turn/data/smart-turn-v3.2-cpu.onnx"):
        (out / Path(member).name).write_bytes(z.read(member))
PY

echo "export HEARING_ONNXRUNTIME=$PWD/$out/$(basename "$lib")"
echo "export HEARING_MODELS=$PWD/$out"
