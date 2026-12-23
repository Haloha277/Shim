#!/usr/bin/env bash
set -euo pipefail

python3 tests/e2e/android/download_firefox_apk.py
timeout 120s adb install -r /tmp/fenix.apk

adb shell wm size 720x1280 || true
adb shell wm density 240 || true
adb shell settings put global window_animation_scale 0 || true
adb shell settings put global transition_animation_scale 0 || true
adb shell settings put global animator_duration_scale 0 || true
python3 tests/e2e/android/prepare_firefox_android.py

python3 tests/e2e/android/serve_fixture.py 8765 >/tmp/shim-fixture-1.log 2>&1 &
python3 tests/e2e/android/serve_fixture.py 8766 >/tmp/shim-fixture-2.log 2>&1 &

npx web-ext run \
  --source-dir android-e2e-dist \
  --target=firefox-android \
  --android-device=emulator-5554 \
  --firefox-apk=org.mozilla.fenix \
  --verbose >/tmp/shim-web-ext-android.log 2>&1 &
WEB_EXT_PID=$!
trap 'kill "$WEB_EXT_PID" 2>/dev/null || true' EXIT

if timeout 150s python3 tests/e2e/android/drive.py; then
  adb logcat -d | grep "SHIM_ANDROID_E2E_RESULT" | tail -n 30 || true
else
  cat /tmp/shim-web-ext-android.log || true
  cat /tmp/shim-fixture-1.log || true
  cat /tmp/shim-fixture-2.log || true
  adb logcat -d | tail -n 250 || true
  exit 1
fi
