#!/usr/bin/env python3
import argparse
import plistlib
import re
from pathlib import Path


REGISTER_CALLBACK = """    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }
"""

FAILURE_CALLBACK = """    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }
"""


def configure_app_delegate(app_delegate):
    source = app_delegate.read_text(encoding="utf-8")
    if "class AppDelegate" not in source:
        raise RuntimeError(f"AppDelegate class not found in {app_delegate}")

    if "import Capacitor" not in source:
        import_match = re.search(r"(?m)^import UIKit\s*$", source)
        if not import_match:
            raise RuntimeError(f"Could not find UIKit import in {app_delegate}")
        source = (
            source[:import_match.end()]
            + "\nimport Capacitor"
            + source[import_match.end():]
        )

    for marker, callback in (
        (".capacitorDidRegisterForRemoteNotifications", REGISTER_CALLBACK),
        (".capacitorDidFailToRegisterForRemoteNotifications", FAILURE_CALLBACK),
    ):
        if marker not in source:
            closing_brace = source.rfind("}")
            if closing_brace < 0:
                raise RuntimeError(f"Could not find AppDelegate closing brace in {app_delegate}")
            source = source[:closing_brace] + "\n" + callback + source[closing_brace:]

    app_delegate.write_text(source, encoding="utf-8")


def configure_entitlement(project_dir):
    app_dir = project_dir / "App"
    entitlement_path = app_dir / "App.entitlements"
    if entitlement_path.exists():
        with entitlement_path.open("rb") as file:
            entitlements = plistlib.load(file)
    else:
        entitlements = {}

    entitlements["aps-environment"] = "production"
    with entitlement_path.open("wb") as file:
        plistlib.dump(entitlements, file, fmt=plistlib.FMT_XML, sort_keys=False)

    project_file = project_dir / "App.xcodeproj" / "project.pbxproj"
    project = project_file.read_text(encoding="utf-8")
    bundle_id_pattern = re.compile(
        r"(?m)^(\s*)PRODUCT_BUNDLE_IDENTIFIER\s*=\s*\"?com\.beequ\.app\"?;\s*$"
    )
    matches = list(bundle_id_pattern.finditer(project))
    if not matches:
        raise RuntimeError(
            f"Could not find com.beequ.app build settings in {project_file}"
        )

    for match in reversed(matches):
        following_settings = project[match.end():match.end() + 256]
        if "CODE_SIGN_ENTITLEMENTS = App/App.entitlements;" not in following_settings:
            project = (
                project[:match.end()]
                + f"\n{match.group(1)}CODE_SIGN_ENTITLEMENTS = App/App.entitlements;"
                + project[match.end():]
            )
    project_file.write_text(project, encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(
        description="Enable APNs callbacks and production entitlement in a generated Capacitor iOS project."
    )
    parser.add_argument("project_dir", type=Path)
    project_dir = parser.parse_args().project_dir

    app_delegate = project_dir / "App" / "AppDelegate.swift"
    if not app_delegate.is_file():
        raise FileNotFoundError(f"AppDelegate.swift not found: {app_delegate}")
    configure_app_delegate(app_delegate)
    configure_entitlement(project_dir)
    print("Configured APNs callbacks and production entitlement.")


if __name__ == "__main__":
    main()
