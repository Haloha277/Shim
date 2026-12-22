#!/usr/bin/env python3
"""Enable Firefox Nightly's Android remote-debugging socket for web-ext."""
import subprocess
import time
import xml.etree.ElementTree as ET

PACKAGE = "org.mozilla.fenix"
WINDOW_XML = "/tmp/shim-firefox-window.xml"


def adb(*args, check=True, timeout=30):
    try:
        return subprocess.run(
            ["adb", *args], check=check, text=True, capture_output=True, timeout=timeout
        )
    except subprocess.TimeoutExpired as error:
        stdout = error.stdout.decode(errors="replace") if isinstance(error.stdout, bytes) else (error.stdout or "")
        stderr = error.stderr.decode(errors="replace") if isinstance(error.stderr, bytes) else (error.stderr or "")
        return subprocess.CompletedProcess(["adb", *args], 124, stdout, stderr or "adb command timed out")


def dump_ui():
    result = adb("shell", "uiautomator", "dump", "--compressed", "/sdcard/window.xml", check=False, timeout=45)
    if result.returncode != 0:
        print("uiautomator dump did not complete: " + (result.stderr or result.stdout))
        return None
    pulled = adb("pull", "/sdcard/window.xml", WINDOW_XML, check=False, timeout=30)
    if pulled.returncode != 0:
        return None
    try:
        return ET.parse(WINDOW_XML).getroot()
    except (OSError, ET.ParseError):
        return None


def bounds_of(node):
    try:
        left_top, right_bottom = node.attrib["bounds"].split("][")
        left, top = map(int, left_top.strip("[").split(","))
        right, bottom = map(int, right_bottom.strip("]").split(","))
        return left, top, right, bottom
    except (KeyError, ValueError):
        return None


def matching_nodes(root, phrase):
    if root is None:
        return []
    needle = phrase.casefold()
    return [
        node for node in root.iter("node")
        if needle in (node.attrib.get("text", "") + " " + node.attrib.get("content-desc", "")).casefold()
        and bounds_of(node)
    ]


def tap_node(node):
    bounds = bounds_of(node)
    if not bounds:
        return False
    left, top, right, bottom = bounds
    adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))
    time.sleep(1)
    return True


def tap_phrase(phrases, attempts=1):
    for _ in range(attempts):
        root = dump_ui()
        for phrase in phrases:
            nodes = matching_nodes(root, phrase)
            if nodes and tap_node(max(nodes, key=lambda item: (bounds_of(item)[2] - bounds_of(item)[0]) * (bounds_of(item)[3] - bounds_of(item)[1]))):
                return True
        time.sleep(1)
    return False


def swipe_down():
    adb("shell", "input", "swipe", "350", "850", "350", "300", "450")
    time.sleep(0.6)


def find_phrase(phrases, scrolls=0):
    for _ in range(scrolls + 1):
        root = dump_ui()
        for phrase in phrases:
            nodes = matching_nodes(root, phrase)
            if nodes:
                return root, phrase, nodes
        swipe_down()
    return dump_ui(), None, []


def dismiss_system_dialogs():
    for _ in range(3):
        root = dump_ui()
        labels = " ".join(
            node.attrib.get("text", "") + " " + node.attrib.get("content-desc", "")
            for node in root.iter("node")
        ) if root is not None else ""
        if "isn't responding" not in labels.lower() and "not responding" not in labels.lower():
            return
        wait_nodes = matching_nodes(root, "Wait")
        if wait_nodes:
            tap_node(wait_nodes[0])
            print("Dismissed Android system ANR prompt with Wait.")
            time.sleep(5)
            continue
        close_nodes = matching_nodes(root, "Close app")
        if close_nodes:
            tap_node(close_nodes[0])
            print("Restarting after Android system ANR prompt.")
            time.sleep(5)
            return
        time.sleep(3)


def handle_first_run():
    for _ in range(16):
        dismiss_system_dialogs()
        root = dump_ui()
        if root is None:
            time.sleep(1)
            continue
        tapped = False
        for phrase in (
            "DON’T ALLOW", "Don't allow", "ALLOW", "CANCEL",
            "Start browsing", "Start using Firefox", "Skip", "Continue",
            "Not now", "No thanks", "Got it", "Accept and continue", "Wait"
        ):
            nodes = matching_nodes(root, phrase)
            if nodes:
                tap_node(nodes[0])
                tapped = True
                break
        if not tapped:
            return
    raise RuntimeError("Firefox first-run onboarding did not finish.")


def open_settings():
    for _ in range(10):
        dismiss_system_dialogs()
        root = dump_ui()
        if matching_nodes(root, "Settings") and matching_nodes(root, "Advanced"):
            return
        menu_opened = tap_phrase(["Open menu", "Menu", "More options"], attempts=1)
        if not menu_opened:
            adb("shell", "input", "keyevent", "82")
            time.sleep(1)
        dismiss_system_dialogs()
        if tap_phrase(["Settings"], attempts=1):
            return
        time.sleep(2)
    raise RuntimeError("Could not open Firefox Settings. UI: " + ui_summary())


def ui_summary():
    root = dump_ui()
    if root is None:
        return "<unavailable>"
    return " | ".join(
        node.attrib.get("text", "") or node.attrib.get("content-desc", "")
        for node in root.iter("node")
        if node.attrib.get("text") or node.attrib.get("content-desc")
    )


def enable_debug_menu():
    root, phrase, nodes = find_phrase(
        ["About Firefox Nightly", "About Firefox"], scrolls=12
    )
    if not nodes:
        raise RuntimeError("About Firefox Nightly entry not found. UI: " + ui_summary())
    tap_node(nodes[0])
    root = dump_ui()
    logo_nodes = matching_nodes(root, "Firefox Nightly") or matching_nodes(root, "Firefox")
    if not logo_nodes:
        raise RuntimeError("Firefox Nightly logo/title not found on About page. UI: " + ui_summary())
    logo = max(
        logo_nodes,
        key=lambda item: (bounds_of(item)[2] - bounds_of(item)[0]) * (bounds_of(item)[3] - bounds_of(item)[1])
    )
    for _ in range(5):
        tap_node(logo)
        time.sleep(0.25)
    print("Tapped Firefox Nightly logo five times to enable the debug menu.")
    adb("shell", "input", "keyevent", "4")
    time.sleep(1)


def enable_remote_debugging():
    root, phrase, nodes = find_phrase(["Remote debugging via USB"], scrolls=14)
    if not nodes:
        raise RuntimeError("Remote debugging via USB setting not found. UI: " + ui_summary())
    is_enabled = any(node.attrib.get("checked", "").lower() == "true" for node in nodes)
    if not is_enabled:
        tap_node(nodes[0])
        time.sleep(1)
    root, phrase, nodes = find_phrase(["Remote debugging via USB"], scrolls=14)
    if not nodes:
        raise RuntimeError("Remote debugging setting disappeared after tapping. UI: " + ui_summary())
    print("Remote debugging setting accessibility state: " + ",".join(node.attrib.get("checked", "unknown") for node in nodes))


def wait_for_debugger_socket():
    deadline = time.time() + 35
    while time.time() < deadline:
        result = adb("shell", "cat", "/proc/net/unix", check=False)
        if "firefox-debugger-socket" in result.stdout:
            print("Firefox Remote Debugging socket is ready.")
            return
        time.sleep(1)
    raise RuntimeError("Firefox debugger socket did not appear after enabling Remote debugging via USB.")


def main():
    adb("shell", "monkey", "-p", PACKAGE, "1", check=False)
    time.sleep(10)
    handle_first_run()
    dismiss_system_dialogs()
    open_settings()
    enable_debug_menu()
    enable_remote_debugging()
    adb("shell", "am", "force-stop", PACKAGE)
    adb("shell", "monkey", "-p", PACKAGE, "1")
    time.sleep(5)
    wait_for_debugger_socket()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("Firefox Android preparation failed: " + str(error))
        raise
