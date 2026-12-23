import subprocess
import time
import xml.etree.ElementTree as ET

def adb(*args, check=True):
    try:
        return subprocess.run(["adb", *args], check=check, text=True, capture_output=True, timeout=20)
    except subprocess.TimeoutExpired as error:
        stdout = error.stdout.decode(errors="replace") if isinstance(error.stdout, bytes) else (error.stdout or "")
        stderr = error.stderr.decode(errors="replace") if isinstance(error.stderr, bytes) else (error.stderr or "")
        return subprocess.CompletedProcess(["adb", *args], 124, stdout, stderr or "adb command timed out")

def dump_ui():
    result = adb("shell", "uiautomator", "dump", "--compressed", "/sdcard/window.xml", check=False)
    if result.returncode != 0:
        return None
    pulled = adb("pull", "/sdcard/window.xml", "/tmp/shim-android-window.xml", check=False)
    if pulled.returncode != 0:
        return None
    try:
        return ET.parse("/tmp/shim-android-window.xml").getroot()
    except (OSError, ET.ParseError):
        return None

def bounds_of(node):
    try:
        left_top, right_bottom = node.attrib.get("bounds", "").split("][")
        left, top = map(int, left_top.strip("[").split(","))
        right, bottom = map(int, right_bottom.strip("]").split(","))
        return left, top, right, bottom
    except ValueError:
        return None

def tap_matching(root, predicate):
    if root is None:
        return False

    def visit(node, ancestor_bounds=None, clickable_bounds=None):
        own_bounds = bounds_of(node)
        current_bounds = own_bounds or ancestor_bounds
        current_clickable = own_bounds if node.attrib.get("clickable") == "true" else clickable_bounds
        text = node.attrib.get("text", "")
        description = node.attrib.get("content-desc", "")
        if predicate(text, description):
            target = current_clickable or current_bounds
            if target:
                left, top, right, bottom = target
                adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))
                return True
        for child in node:
            if visit(child, current_bounds, current_clickable):
                return True
        return False

    return visit(root)

deadline = time.time() + 120
button_tapped = False
network_button_tapped = False
clipboard_button_tapped = False
allow_taps = 0
advanced_permission_tapped = False
last_dump = None
while time.time() < deadline:
    root = dump_ui()
    last_dump = root
    if not button_tapped:
        button_tapped = tap_matching(root, lambda text, desc: "Grant script execution permission" in text or "Grant script execution permission" in desc)
        if button_tapped:
            print("Tapped Android lifecycle harness script-permission button.")
        else:
            tap_matching(root, lambda text, desc: any(word in (text + " " + desc).lower() for word in ["ok", "okay", "start browsing", "skip", "continue", "not now", "no thanks", "start using firefox"]))
    elif not advanced_permission_tapped:
        advanced_permission_tapped = tap_matching(
            root,
            lambda text, desc: "allow unverified third-party scripts to access your data" in (text + " " + desc).lower()
        )
        if advanced_permission_tapped:
            print("Enabled Firefox userScripts permission in the add-on confirmation screen.")
    elif allow_taps < 5:
        tapped = tap_matching(root, lambda text, desc: (text + " " + desc).strip().lower() in {"allow", "allow access", "grant", "allow all"})
        if tapped:
            allow_taps += 1
            print("Accepted Firefox permission prompt (" + str(allow_taps) + ").")
        elif root is not None:
            visible_allow = [
                node for node in root.iter("node")
                if (node.attrib.get("text", "") + " " + node.attrib.get("content-desc", "")).strip().lower() == "allow"
            ]
            if visible_allow:
                print("Firefox Allow control detected but has no usable bounds: " + repr([node.attrib for node in visible_allow]))
    all_text = " ".join(node.attrib.get("text", "") for node in root.iter("node")) if root is not None else ""
    if button_tapped and advanced_permission_tapped and not network_button_tapped and "Script permission granted. Grant fixture network access next." in all_text:
        network_button_tapped = tap_matching(
            root,
            lambda text, desc: "Grant fixture network access" in text or "Grant fixture network access" in desc
        )
        if network_button_tapped:
            print("Tapped Android lifecycle harness fixture-network permission button.")
    if network_button_tapped and not clipboard_button_tapped and "Fixture host permission granted. Grant clipboard access next." in all_text:
        clipboard_button_tapped = tap_matching(
            root,
            lambda text, desc: "Grant clipboard access and run tests" in text or "Grant clipboard access and run tests" in desc
        )
        if clipboard_button_tapped:
            print("Tapped Android lifecycle harness clipboard-permission button.")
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
                "PASS: SPA hashchange",
                "PASS: GM_registerMenuCommand registers",
                "PASS: menu command callback executes in USER_SCRIPT world",
                "PASS: GM_unregisterMenuCommand removes command",
                "PASS: GM_addElement inserts into page DOM",
                "PASS: GM_setClipboard writes through extension clipboard permission",
                "PASS: unsafeWindow fails closed when wrappedJSObject is unavailable",
                "PASS: GM_xmlhttpRequest streams responseText through readyState 3 and load"
            ]):
                print("Firefox Android lifecycle E2E: all checks passed")
                raise SystemExit(0)
            if "WAIT/FAIL:" in all_text:
                print("Firefox Android lifecycle E2E reported incomplete checks:")
                print(all_text)
                raise SystemExit(1)
    time.sleep(2)

if last_dump is not None:
    print("Last Android accessibility tree:")
    for node in last_dump.iter("node"):
        text = node.attrib.get("text", "")
        description = node.attrib.get("content-desc", "")
        if text or description:
            print(repr({"text": text, "description": description, "bounds": node.attrib.get("bounds"), "clickable": node.attrib.get("clickable")}))
raise SystemExit("Firefox Android lifecycle E2E timed out or failed")
