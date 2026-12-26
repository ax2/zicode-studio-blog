"""Fetch a private commissioning snapshot on the receiver, never the source repo.

The administrator pipes one short-lived GitHub redirect on standard input.
No request headers, URLs, archive paths, credentials or response bodies are logged.
The normal Node receiver still verifies the signed release and every public byte.
"""
import hashlib
import json
import os
import re
import shutil
import ssl
import sys
import tarfile
import tempfile
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit
from urllib.request import HTTPRedirectHandler, HTTPSHandler, ProxyHandler, build_opener

MIB = 1024 * 1024
LIMIT = 4 * 1024 * MIB + 32 * MIB


def require(condition):
    if not condition:
        raise ValueError("invalid initial snapshot")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def check_url(url, repository, commit):
    require(re.fullmatch(r"[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}", repository))
    require(re.fullmatch(r"[a-f0-9]{40}", commit))
    require(url.isascii() and not re.search(r"[\x00-\x20\x7f\\]", url))
    target = urlsplit(url)
    require(target.scheme == "https" and target.netloc == "codeload.github.com" and not target.fragment)
    require(target.path == f"/{repository}/legacy.tar.gz/{commit}")
    query = parse_qsl(target.query, keep_blank_values=True, strict_parsing=True)
    require(len(query) == 1 and query[0][0] == "token" and query[0][1])


def unpack(stream, folder, commit, expected):
    # Never extract arbitrary tar paths, permissions, sparse entries or links.
    prefix = None
    total = versions = blocks = 0
    with tarfile.open(fileobj=stream, mode="r|gz", bufsize=256 * 1024) as archive:
        for entry in archive:
            if prefix is None:
                # GitHub can use either the abbreviated or full requested SHA.
                require(entry.isdir() and re.fullmatch(r"[A-Za-z0-9_.-]+", entry.name))
                require(entry.name.rpartition("-")[2] in (commit, commit[:7]))
                prefix = entry.name + "/"
                continue
            require(entry.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and not entry.sparse)
            require(entry.name.startswith(prefix) and not entry.linkname)
            name = entry.name[len(prefix):]
            if name == "channel.json":
                maximum = 8192
            elif re.fullmatch(r"version-[0-9a-f]{64}\.json", name):
                versions += 1
                # The signed instruction selects one index. A commissioning
                # retry can also carry the active and previous release indexes.
                require(versions <= 3)
                maximum = 24 * MIB
            else:
                require(re.fullmatch(r"block-[0-9a-f]{40}", name))
                blocks += 1
                require(blocks <= 342)
                maximum = 12 * MIB
            total += entry.size
            require(0 < entry.size <= maximum and total <= LIMIT)
            target = folder / name
            with archive.extractfile(entry) as source, target.open("xb") as dest:
                shutil.copyfileobj(source, dest, 256 * 1024)
            require(target.stat().st_size == entry.size)
    require(1 <= versions <= 3 and blocks > 0)
    require(hashlib.sha256((folder / "channel.json").read_bytes()).hexdigest() == expected)
    return {"blocks": blocks, "bytes": total}


def main():
    os.umask(0o077)
    require(len(sys.argv) == 2)
    config = json.loads(Path(sys.argv[1]).read_bytes())
    require(config["role"] == "receiver" and config.get("provider", "github") == "github")
    require(config["protectArticles"] is True and config["publicUrl"].startswith("https://"))
    root = Path(config["root"])
    require(root.is_absolute() and root.resolve() == root and root.is_dir())
    data = sys.stdin.buffer.read(16385)
    require(len(data) <= 16384)
    job = json.loads(data)
    commit, expected = job["commit"], job["id"]
    require(re.fullmatch(r"[a-f0-9]{64}", expected) and job["repositoryId"] == config["repositoryId"])
    check_url(job["url"], config["repository"], commit)
    dest = root.with_name(root.name + ".install-" + expected)
    require(not os.path.lexists(dest))
    context = ssl.create_default_context()
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    client = build_opener(ProxyHandler({}), NoRedirect(), HTTPSHandler(context=context))
    with tempfile.TemporaryDirectory(dir=root.parent, prefix=".initial-") as temp:
        folder = Path(temp) / "snapshot"
        folder.mkdir(mode=0o700)
        with client.open(job["url"], timeout=90) as stream:
            require(stream.status == 200)
            counts = unpack(stream, folder, commit, expected)
        # Only the dedicated receiver needs to read these files.
        if os.geteuid() == 0:
            uid, gid = root.stat().st_uid, root.stat().st_gid
            require(uid != 0)
            for file in folder.iterdir():
                os.chown(file, uid, gid)
            os.chown(folder, uid, gid)
        folder.rename(dest)
    print(json.dumps(counts))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("initial download failed", file=sys.stderr)
        sys.exit(1)
