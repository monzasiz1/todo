import importlib.util
import plistlib
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).with_name("configure_ios_push.py")
SPEC = importlib.util.spec_from_file_location("configure_ios_push", SCRIPT)
CONFIGURATOR = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CONFIGURATOR)


class ConfigureIosPushTests(unittest.TestCase):
    def test_configuration_is_idempotent(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            project_dir = Path(temp_dir) / "App"
            app_dir = project_dir / "App"
            app_dir.mkdir(parents=True)
            project_file_dir = project_dir / "App.xcodeproj"
            project_file_dir.mkdir()
            app_delegate = app_dir / "AppDelegate.swift"
            app_delegate.write_text(
                "import UIKit\n"
                "@UIApplicationMain\n"
                "class AppDelegate: UIResponder, UIApplicationDelegate {\n"
                "}\n",
                encoding="utf-8",
            )
            project_file = project_file_dir / "project.pbxproj"
            project_file.write_text(
                "PRODUCT_BUNDLE_IDENTIFIER = com.beequ.app;\n"
                "PRODUCT_BUNDLE_IDENTIFIER = com.beequ.app;\n",
                encoding="utf-8",
            )

            CONFIGURATOR.configure_app_delegate(app_delegate)
            CONFIGURATOR.configure_entitlement(project_dir)
            CONFIGURATOR.configure_app_delegate(app_delegate)
            CONFIGURATOR.configure_entitlement(project_dir)

            delegate_source = app_delegate.read_text(encoding="utf-8")
            project_source = project_file.read_text(encoding="utf-8")
            entitlement_file = app_dir / "App.entitlements"
            with entitlement_file.open("rb") as file:
                entitlements = plistlib.load(file)

            self.assertEqual(delegate_source.count(".capacitorDidRegisterForRemoteNotifications"), 1)
            self.assertEqual(delegate_source.count(".capacitorDidFailToRegisterForRemoteNotifications"), 1)
            self.assertEqual(project_source.count("CODE_SIGN_ENTITLEMENTS = App/App.entitlements;"), 2)
            self.assertEqual(entitlements["aps-environment"], "production")


if __name__ == "__main__":
    unittest.main()
