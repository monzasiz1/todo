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


if __name__ == "__main__":
    unittest.main()
