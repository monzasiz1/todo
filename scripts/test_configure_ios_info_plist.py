import importlib.util
import plistlib
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).with_name("configure_ios_info_plist.py")
SPEC = importlib.util.spec_from_file_location("configure_ios_info_plist", SCRIPT)
CONFIGURATOR = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CONFIGURATOR)


class ConfigureIosInfoPlistTests(unittest.TestCase):
    def test_adds_usage_strings_and_keeps_existing_keys(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            info_plist = Path(temp_dir) / "Info.plist"
            with info_plist.open("wb") as file:
                plistlib.dump({"CFBundleIdentifier": "com.beequ.app"}, file)

            CONFIGURATOR.configure_info_plist(info_plist)
            CONFIGURATOR.configure_info_plist(info_plist)

            with info_plist.open("rb") as file:
                values = plistlib.load(file)

            self.assertEqual(values["CFBundleIdentifier"], "com.beequ.app")
            self.assertTrue(values["NSCameraUsageDescription"])
            self.assertTrue(values["NSPhotoLibraryUsageDescription"])
            self.assertIs(values["ITSAppUsesNonExemptEncryption"], False)

    def test_restricts_build_to_iphone(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            project_dir = Path(temp_dir)
            (project_dir / "App.xcodeproj").mkdir()
            project_file = project_dir / "App.xcodeproj" / "project.pbxproj"
            project_file.write_text(
                "TARGETED_DEVICE_FAMILY = \"1,2\";\n"
                "TARGETED_DEVICE_FAMILY = \"1,2\";\n",
                encoding="utf-8",
            )

            CONFIGURATOR.configure_iphone_only(project_dir)
            CONFIGURATOR.configure_iphone_only(project_dir)

            source = project_file.read_text(encoding="utf-8")
            self.assertEqual(source.count("TARGETED_DEVICE_FAMILY = 1;"), 2)
            self.assertNotIn("1,2", source)


if __name__ == "__main__":
    unittest.main()
