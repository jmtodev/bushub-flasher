#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'HELP'
Bushub Firmware Flasher — manifest generator

Usage:
  ./generate-manifest.sh <firmware.bin> <version> [description] [manifest.json]

Example:
  ./generate-manifest.sh firmware/stm32g431/bushub-g4.bin 1.0.1 \
    "Improved USB handling" firmware/manifest.json

The firmware path in the manifest is stored relative to the manifest directory.
Requirements: Bash and Python 3.
HELP
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then usage; exit 0; fi
if [[ $# -lt 2 || $# -gt 4 ]]; then usage >&2; exit 2; fi
firmware_file=$1
version=$2
description=${3:-"Bushub G4 firmware release"}
manifest_file=${4:-"firmware/manifest.json"}

[[ -f "$firmware_file" ]] || { echo "Error: firmware not found: $firmware_file" >&2; exit 1; }
case "$firmware_file" in
  *.bin|*.BIN) ;;
  *) echo "Error: only raw .bin firmware is supported." >&2; exit 1 ;;
esac

python3 - "$firmware_file" "$version" "$description" "$manifest_file" <<'PY'
import hashlib, json, os, sys, tempfile
firmware_arg, version, description, manifest_arg = sys.argv[1:]
if not version.strip(): raise SystemExit('Error: version cannot be empty.')
firmware = os.path.realpath(firmware_arg)
manifest = os.path.abspath(manifest_arg)
size = os.path.getsize(firmware)
if size <= 0: raise SystemExit('Error: firmware is empty.')
if size > 128 * 1024: raise SystemExit(f'Error: firmware is {size} bytes; target flash is 128 KB.')
if size % 8: raise SystemExit('Error: STM32G4 firmware size must be 8-byte aligned.')
h = hashlib.sha256()
with open(firmware, 'rb') as f:
    for chunk in iter(lambda: f.read(1024 * 1024), b''): h.update(chunk)
folder = os.path.dirname(manifest)
os.makedirs(folder, exist_ok=True)
relative = os.path.relpath(firmware, folder).replace(os.sep, '/')
data = {
  'device': 'STM32G431CBU6',
  'firmware': {
    'version': version,
    'name': 'Bushub G4 Firmware',
    'description': description,
    'file': relative,
    'format': 'bin',
    'flash_address': '0x08000000',
    'size': size,
    'sha256': h.hexdigest()
  }
}
fd, tmp = tempfile.mkstemp(prefix='.manifest-', suffix='.json', dir=folder, text=True)
try:
    with os.fdopen(fd, 'w', encoding='utf-8') as out:
        json.dump(data, out, indent=2); out.write('\n')
    os.replace(tmp, manifest)
except Exception:
    try: os.unlink(tmp)
    except FileNotFoundError: pass
    raise
print(f'Manifest generated: {manifest}')
print(f'Firmware: {relative}\nVersion: {version}\nSize: {size} bytes\nSHA-256: {h.hexdigest()}')
PY
