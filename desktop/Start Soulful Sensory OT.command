#!/bin/bash
cd "$(dirname "$0")"
if [ -x "./Soulful Sensory OT.app/Contents/MacOS/Soulful Sensory OT" ]; then
  open "./Soulful Sensory OT.app"
  exit 0
fi
if command -v node >/dev/null 2>&1; then
  node "./start.js"
  exit $?
fi
echo "Open the Soulful Sensory OT app, or install Node.js and run this file again."
read -r _
