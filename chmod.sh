#!/usr/bin/env bash
# Restore only the owner's execute bit. Never run the selected scripts.
set -euo pipefail

if ! command -v python3 >/dev/null; then
  printf '%s\n' 'chmod.sh requires Python 3 on Linux, macOS or WSL.' >&2
  exit 2
fi

# Use file descriptors so validation and chmod refer to the same files.
exec python3 -I -B - "${BASH_SOURCE[0]}" "$@" <<'PY'
import argparse
import os
import stat
import sys
from contextlib import ExitStack
from pathlib import Path

root = Path(sys.argv.pop(1)).absolute().parent
cli = argparse.ArgumentParser(
    prog="bash chmod.sh", allow_abbrev=False,
    description="Preview owner execute permissions for the Aura-Core shell scripts.",
    epilog="Exit 0 on success, 1 for missing bits in check mode, 2 on error.",
)
mode = cli.add_mutually_exclusive_group()
mode.add_argument("--dry-run", action="store_true", help="preview changes (default)")
mode.add_argument("--check", action="store_true", help="report missing bits without writing")
mode.add_argument("--apply", action="store_true", help="add owner execute permission only")
cli.add_argument("--xformers", metavar="PATH", type=Path,
                 help="also include your local xFormers build.sh, relative to the current directory or absolute")
args = cli.parse_args()
if os.name != "posix" or not hasattr(os, "O_NOFOLLOW"):
    cli.error("Use Linux, macOS or WSL with POSIX file permissions.")

targets = [root / name for name in (
    "chmod.sh", "Wake-SKYGRID.sh", "ios/SKYGRIDLink/verify.sh", "scripts/skygrid-ramp-smoke.sh",
)]
if args.xformers is not None:
    if args.xformers.name != "build.sh":
        cli.error("--xformers needs the path to build.sh")
    targets.append(args.xformers.absolute())


def open_script(path, stack):
    # Check each directory as well as the leaf without following symlinks.
    parent = None
    for part in path.parts[:-1]:
        parent = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
        stack.callback(os.close, parent)
    entry = os.stat(path.name, dir_fd=parent, follow_symlinks=False)
    if not stat.S_ISREG(entry.st_mode):
        raise ValueError("expected a regular file, no symlinks")
    fd = os.open(path.name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=parent)
    stack.callback(os.close, fd)
    info = os.fstat(fd)
    if not os.path.samestat(entry, info) or info.st_nlink != 1:
        raise ValueError("expected a regular file with one link")
    if info.st_uid != os.geteuid() or info.st_mode & 0o7000:
        raise ValueError("expected a file you own without special permission bits")
    if os.read(fd, 80).split(b"\n", 1)[0] not in (b"#!/usr/bin/env bash", b"#!/bin/bash"):
        raise ValueError("expected a Bash script with LF line endings")
    return fd, stat.S_IMODE(info.st_mode)


try:
    with ExitStack() as stack:
        pending = []
        for path in targets:
            fd, bits = open_script(path, stack)
            if not bits & stat.S_IXUSR:
                pending.append((path, fd, bits))
        if not pending:
            print("Owner execute permission is set on all selected scripts.")
        for path, fd, bits in pending:
            updated = bits | stat.S_IXUSR
            if args.apply:
                if stat.S_IMODE(os.fstat(fd).st_mode) != bits:
                    raise ValueError("permissions changed during the preview")
                os.fchmod(fd, updated)
                if stat.S_IMODE(os.fstat(fd).st_mode) != updated:
                    raise ValueError("could not verify the new permissions")
            print("Updated" if args.apply else "Would update", path, f"{bits:04o} -> {updated:04o}")
        if pending and args.check:
            sys.exit(1)
except (OSError, ValueError) as exc:
    print(f"chmod.sh: {path}: {exc}", file=sys.stderr)
    sys.exit(2)
PY
