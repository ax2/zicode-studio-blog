"""Offline validation of the commissioning downloader. No network or account required."""
from hashlib import sha256
from importlib.util import module_from_spec, spec_from_file_location
import io
from pathlib import Path
import tarfile
import tempfile
import unittest

spec = spec_from_file_location("initial", Path(__file__).with_name("pull-initial.py"))
initial = module_from_spec(spec)
spec.loader.exec_module(initial)
COMMIT = "a" * 40
ROOT = "sample-site-" + COMMIT[:7]
VERSION = "version-" + "1" * 64 + ".json"
BLOCK = "block-" + "2" * 40
CHANNEL = b"test instruction"
EXPECTED = sha256(CHANNEL).hexdigest()
FILES = [("channel.json", CHANNEL), (VERSION, b"index"), (BLOCK, b"body")]


def archive(files, name=ROOT):
    out = io.BytesIO()
    with tarfile.open(mode="w:gz", fileobj=out) as tar:
        header = tarfile.TarInfo(name)
        header.type = tarfile.DIRTYPE
        tar.addfile(header)
        for path, payload in files:
            item = tarfile.TarInfo(name + "/" + path)
            if payload is None:
                item.type = tarfile.SYMTYPE
                item.linkname = "channel.json"
                tar.addfile(item)
            else:
                item.size = len(payload)
                tar.addfile(item, io.BytesIO(payload))
    out.seek(0)
    return out


class Commissioning(unittest.TestCase):
    def test_redirect_for_exact_commit_only(self):
        prefix = "https://codeload.github.com"
        path = "/sample/site/legacy.tar.gz/" + COMMIT
        query = "?token=synthetic"
        initial.check_url(prefix + path + query, "sample/site", COMMIT)
        for target in [prefix + ".invalid" + path + query, prefix + path + query + "&extra=1",
                       prefix + path + query + "#url", prefix + path + query + "\n",
                       prefix + path, prefix + path.replace(COMMIT, "main") + query]:
            with self.assertRaises(ValueError):
                initial.check_url(target, "sample/site", COMMIT)

    def test_first_snapshot_and_correction(self):
        for extra in ([], [(VERSION.replace("1", "2"), b"extra"), (VERSION.replace("1", "3"), b"older")]):
            with tempfile.TemporaryDirectory() as tmp:
                info = initial.unpack(archive(FILES + extra), Path(tmp), COMMIT, EXPECTED)
                self.assertEqual(info["blocks"], 1)
                self.assertEqual((Path(tmp) / BLOCK).read_bytes(), b"body")

    def test_no_paths_links_duplicate_commands_or_mixed_instructions(self):
        for files in [FILES[:-1], FILES + [("../escape", b"text")], FILES + [FILES[0]],
                      FILES[:2] + [(BLOCK, None)], FILES + [("extra.json", b"test")],
                      [("channel.json", b"tampered")] + FILES[1:],
                      FILES + [(VERSION.replace("1", n), b"index") for n in ["2", "3", "4"]]]:
            with tempfile.TemporaryDirectory() as tmp:
                with self.assertRaises((ValueError, FileExistsError)):
                    initial.unpack(archive(files), Path(tmp), COMMIT, EXPECTED)
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                initial.unpack(archive(FILES, "wrong"), Path(tmp), COMMIT, EXPECTED)


if __name__ == "__main__":
    unittest.main()
