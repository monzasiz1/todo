#!/usr/bin/env python3
import argparse
import plistlib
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


def main():
    parser = argparse.ArgumentParser(
        description="Add privacy usage strings and export compliance to a generated Capacitor iOS project."
    )
    parser.add_argument("project_dir", type=Path)
    project_dir = parser.parse_args().project_dir

    info_plist = project_dir / "App" / "Info.plist"
    if not info_plist.is_file():
        raise FileNotFoundError(f"Info.plist not found: {info_plist}")
    configure_info_plist(info_plist)
    print("Configured camera/photo usage strings and export compliance.")


if __name__ == "__main__":
    main()
