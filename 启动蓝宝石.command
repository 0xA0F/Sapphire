#!/bin/bash
cd "$(dirname "$0")"
if [ ! -d "node_modules" ]; then
  echo "[Sapphire] Installing dependencies..."
  npm install
fi
if [ ! -f "dist/index.html" ]; then
  echo "[Sapphire] Building interface..."
  npm run build
fi
npx electron .
