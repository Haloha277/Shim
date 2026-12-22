#!/usr/bin/env python3
"""Download the newest official Firefox for Android x86_64 Nightly APK."""
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
import re
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin
from urllib.request import Request, urlopen

BASE = "https://ftp.mozilla.org/pub/fenix/nightly/"
OUTPUT = Path("/tmp/fenix.apk")
USER_AGENT = "Shim-Android-Lifecycle-E2E/1.0"
DIRECTORY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}-fenix-[^/]+-android-x86_64/$")
APK_RE = re.compile(r"^fenix-[^/]+\.multi\.android-x86_64\.apk$")


class ListingParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.entries = set()
        self.in_cell = False
        self.cell_text = []

    def handle_starttag(self, tag, attrs):
        if tag.lower() == "td":
            self.in_cell = True
            self.cell_text = []
        elif tag.lower() == "a":
            for name, value in attrs:
                if name.lower() == "href" and value:
                    self.entries.add(value.strip())

    def handle_data(self, data):
        if self.in_cell:
            self.cell_text.append(data)

    def handle_endtag(self, tag):
        if tag.lower() == "td" and self.in_cell:
            value = "".join(self.cell_text).strip()
            if value:
                self.entries.add(value)
            self.in_cell = False
            self.cell_text = []


def get(url):
    request = Request(url, headers={"User-Agent": USER_AGENT})
    with urlopen(request, timeout=45) as response:
        return response.read()


def list_entries(url):
    parser = ListingParser()
    parser.feed(get(url).decode("utf-8", errors="replace"))
    return parser.entries


def previous_months(now, count=6):
    year, month = now.year, now.month
    for _ in range(count):
        yield year, month
        month -= 1
        if month == 0:
            year -= 1
            month = 12


def latest_apk_url():
    failures = []
    for year, month in previous_months(datetime.now(timezone.utc)):
        month_url = f"{BASE}{year}/{month:02d}/"
        try:
            folders = sorted({
                entry for entry in list_entries(month_url)
                if DIRECTORY_RE.fullmatch(entry)
            }, reverse=True)
        except (HTTPError, URLError, TimeoutError) as error:
            failures.append(f"{month_url}: {error}")
            continue
        for folder in folders:
            folder_url = urljoin(month_url, folder)
            try:
                apk_names = [
                    entry for entry in list_entries(folder_url)
                    if APK_RE.fullmatch(entry)
                ]
            except (HTTPError, URLError, TimeoutError) as error:
                failures.append(f"{folder_url}: {error}")
                continue
            if apk_names:
                return urljoin(folder_url, sorted(apk_names)[-1])
    details = "\n".join(failures[-6:])
    raise RuntimeError("No official x86_64 Fenix Nightly APK found in the last six archive months. " + details)


def main():
    url = latest_apk_url()
    request = Request(url, headers={"User-Agent": USER_AGENT})
    size = 0
    with urlopen(request, timeout=120) as response, OUTPUT.open("wb") as output:
        while chunk := response.read(1024 * 1024):
            output.write(chunk)
            size += len(chunk)
    with OUTPUT.open("rb") as apk:
        if apk.read(4) != b"PK\x03\x04":
            raise RuntimeError("Downloaded Firefox artifact is not a ZIP/APK archive.")
    if size < 10 * 1024 * 1024:
        raise RuntimeError(f"Downloaded Firefox APK is unexpectedly small: {size} bytes.")
    print(f"Downloaded official Firefox Nightly APK: {url}")
    print(f"APK size: {size} bytes")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"Firefox APK download failed: {error}", file=sys.stderr)
        raise
