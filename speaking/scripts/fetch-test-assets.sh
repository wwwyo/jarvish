#!/usr/bin/env bash
# Fetches what the Style-Bert-VITS2 engine's tests need into target/assets, checked by SHA-256:
#   - ONNX Runtime 1.32.0's library, from its Python wheel on PyPI (Linux x86_64 or macOS arm64), the same one the
#     hearing crate and the app use
#   - jpreprocess's build of the NAIST Japanese dictionary, from jpreprocess's v0.17.0 release on GitHub
# Then run `cargo test --features sbv2` with the variables it prints.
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
fetch https://github.com/jpreprocess/jpreprocess/releases/download/v0.17.0/naist-jdic-jpreprocess.tar.gz \
  d4eeca55d17830325c8d837f12dd003c60d9ccc2ed89dabbbe6fb02c1e275a74 naist-jdic.tar.gz

python3 - "$out" "$lib" <<'PY'
import sys, zipfile
from pathlib import Path
out, lib = Path(sys.argv[1]), sys.argv[2]
with zipfile.ZipFile(out / "onnxruntime.whl") as z:
    (out / Path(lib).name).write_bytes(z.read(lib))
PY
tar -xzf "$out/naist-jdic.tar.gz" -C "$out" naist-jdic

echo "export SBV2_ONNXRUNTIME=$PWD/$out/$(basename "$lib")"
echo "export SBV2_DICTIONARY=$PWD/$out/naist-jdic"
