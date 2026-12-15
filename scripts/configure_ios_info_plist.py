#!/usr/bin/env python3
import argparse
import plistlib
import re
from pathlib import Path


# iOS terminates the app when the web view offers "Take Photo" for an
# <input type="file" accept="image/*"> and no camera usage string is present.
INFO_PLIST_VALUES = {
    "NSCameraUsageDescription": (
        "BeeQu verwendet die Kamera, damit du Fotos als Profilbild oder als "
        "Anhang zu Aufgaben aufnehmen kannst."
    ),
    "NSPhotoLibraryUsageDescription": (
        "BeeQu greift auf deine Fotos zu, damit du ein Bild als Profilbild oder "
        "als Anhang zu Aufgaben auswählen kannst."
    ),
    # The app only uses standard HTTPS, which is exempt from export compliance.
    "ITSAppUsesNonExemptEncryption": False,
}


def configure_info_plist(info_plist):
    with info_plist.open("rb") as file:
        values = plistlib.load(file)
    values.update(INFO_PLIST_VALUES)
    with info_plist.open("wb") as file:
        plistlib.dump(values, file, fmt=plistlib.FMT_XML, sort_keys=False)


def configure_iphone_only(project_dir):
    project_file = project_dir / "App.xcodeproj" / "project.pbxproj"
    project = project_file.read_text(encoding="utf-8")
    pattern = re.compile(r"TARGETED_DEVICE_FAMILY = \"?[0-9,]+\"?;")
    if not pattern.search(project):
        raise RuntimeError(f"TARGETED_DEVICE_FAMILY not found in {project_file}")
    project_file.write_text(pattern.sub("TARGETED_DEVICE_FAMILY = 1;", project), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(
        description="Add privacy usage strings, export compliance and iPhone-only device family to a generated Capacitor iOS project."
    )
    parser.add_argument("project_dir", type=Path)
    project_dir = parser.parse_args().project_dir

    info_plist = project_dir / "App" / "Info.plist"
    if not info_plist.is_file():
        raise FileNotFoundError(f"Info.plist not found: {info_plist}")
    configure_info_plist(info_plist)
    configure_iphone_only(project_dir)
    print("Configured usage strings, export compliance and iPhone-only device family.")


if __name__ == "__main__":
    main()
