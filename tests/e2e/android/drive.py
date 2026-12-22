import subprocess
import time
import xml.etree.ElementTree as ET

def adb(*args, check=True):
    try:
        return subprocess.run(["adb", *args], check=check, text=True, capture_output=True, timeout=8)
    except subprocess.TimeoutExpired as error:
        return subprocess.CompletedProcess(["adb", *args], 124, error.stdout or "", error.stderr or "adb command timed out")

def dump_ui():
    adb("shell", "uiautomator", "dump", "/sdcard/window.xml", check=False)
    adb("pull", "/sdcard/window.xml", "/tmp/shim-android-window.xml", check=False)
    try:
        return ET.parse("/tmp/shim-android-window.xml").getroot()
    except (OSError, ET.ParseError):
        return None

def tap_matching(root, predicate):
    if root is None:
        return False
    for node in root.iter("node"):
        text = node.attrib.get("text", "")
        description = node.attrib.get("content-desc", "")
        if not predicate(text, description):
            continue
        bounds = node.attrib.get("bounds", "")
        try:
            left_top, right_bottom = bounds.split("][")
            left, top = map(int, left_top.strip("[").split(","))
            right, bottom = map(int, right_bottom.strip("]").split(","))
        except ValueError:
            continue
        adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))
        return True
    return False

deadline = time.time() + 120
button_tapped = False
allow_taps = 0
last_dump = None
while time.time() < deadline:
    root = dump_ui()
    last_dump = root
    if not button_tapped:
        button_tapped = tap_matching(root, lambda text, desc: "Grant permissions and run Android lifecycle test" in text or "Grant permissions and run Android lifecycle test" in desc)
        if not button_tapped:
            tap_matching(root, lambda text, desc: any(word in (text + " " + desc).lower() for word in ["ok", "okay", "start browsing", "skip", "continue", "not now", "no thanks", "start using firefox"]))
    elif allow_taps < 3:
        if tap_matching(root, lambda text, desc: text.strip().lower() in {"allow", "allow access", "grant"} or desc.strip().lower() in {"allow", "allow access", "grant"}):
            allow_taps += 1
    if root is not None:
        all_text = " ".join(node.attrib.get("text", "") for node in root.iter("node"))
        if "SHIM ANDROID E2E RESULTS" in all_text:
            if all(label in all_text for label in [
                "PASS: document-start before body",
                "PASS: document-body after body exists",
                "PASS: cross-origin iframe injection",
                "PASS: @noframes excludes iframe",
                "PASS: SPA pushState",
                "PASS: SPA replaceState",
                "PASS: SPA hashchange"
            ]):
                print("Firefox Android lifecycle E2E: all checks passed")
                raise SystemExit(0)
            if "WAIT/FAIL:" in all_text:
                print(all_text)
    time.sleep(2)

if last_dump is not None:
    print("Last Android accessibility tree:")
    print(" ".join(node.attrib.get("text", "") for node in last_dump.iter("node")))
raise SystemExit("Firefox Android lifecycle E2E timed out or failed")
