#!/usr/bin/env python3
"""Disable unencrypted HTTP in the generated Tauri Android manifest."""
from pathlib import Path
import sys
import xml.etree.ElementTree as ET

ANDROID_NS = "http://schemas.android.com/apk/res/android"
ET.register_namespace("android", ANDROID_NS)

manifest = Path(sys.argv[1])
tree = ET.parse(manifest)
application = tree.getroot().find("application")
if application is None:
    raise SystemExit(f"Android application element not found in {manifest}")

application.set(f"{{{ANDROID_NS}}}usesCleartextTraffic", "false")
tree.write(manifest, encoding="utf-8", xml_declaration=True)

verified = ET.parse(manifest).getroot().find("application")
if verified is None or verified.get(f"{{{ANDROID_NS}}}usesCleartextTraffic") != "false":
    raise SystemExit("Failed to disable cleartext HTTP in the Android manifest")
print(f"Disabled cleartext HTTP in {manifest}")
