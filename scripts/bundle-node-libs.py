#!/usr/bin/env python3
"""Copy non-system dylib dependencies of the Node sidecar into Tauri resources."""
import os
import re
import shutil
import stat
import subprocess
import sys
from pathlib import Path


def run(*args):
    return subprocess.check_output(args, text=True)


def rpaths(binary):
    lines = run("otool", "-l", str(binary)).splitlines()
    found = []
    for i, line in enumerate(lines):
        if line.strip() == "cmd LC_RPATH" and i + 2 < len(lines):
            match = re.search(r"path (.+?) \(offset", lines[i + 2])
            if match:
                found.append(match.group(1))
    return found


def dependencies(binary):
    lines = run("otool", "-L", str(binary)).splitlines()[1:]
    return [line.strip().split(" ", 1)[0] for line in lines if line.strip()]


def resolve(dep, binary, node_home):
    executable_dir = Path(binary).parent
    loader_dir = Path(binary).parent
    candidates = []
    if dep.startswith("@loader_path/"):
        candidates.append(loader_dir / dep.removeprefix("@loader_path/"))
    elif dep.startswith("@executable_path/"):
        candidates.append(executable_dir / dep.removeprefix("@executable_path/"))
    elif dep.startswith("@rpath/"):
        suffix = dep.removeprefix("@rpath/")
        candidates.append(node_home / "lib" / suffix)
        candidates.append(node_home / suffix)
        for rpath in rpaths(binary):
            expanded = rpath.replace("@loader_path", str(loader_dir)).replace("@executable_path", str(executable_dir))
            candidates.append(Path(expanded) / suffix)
    elif dep.startswith("/"):
        candidates.append(Path(dep))
    for candidate in candidates:
        if candidate.is_file():
            return candidate.resolve()
    return None


def main():
    if len(sys.argv) != 3:
        raise SystemExit("usage: bundle-node-libs.py NODE_EXECUTABLE OUTPUT_DIR")
    node = Path(sys.argv[1]).resolve()
    output = Path(sys.argv[2])
    node_home = node.parent.parent
    output.mkdir(parents=True, exist_ok=True)
    queue = [node]
    seen = {node}
    copied = {}
    while queue:
        binary = queue.pop()
        for dep in dependencies(binary):
            if dep.startswith(("/usr/lib/", "/System/Library/")):
                continue
            resolved = resolve(dep, binary, node_home)
            if resolved is None:
                raise RuntimeError(f"Cannot resolve Node runtime dependency: {dep} from {binary}")
            name = resolved.name
            target = output / name
            previous = copied.get(name)
            if previous and previous != resolved:
                raise RuntimeError(f"Conflicting dylib names: {previous} and {resolved}")
            if not previous:
                temporary = output / (name + ".tmp")
                if temporary.exists():
                    temporary.chmod(stat.S_IRUSR | stat.S_IWUSR)
                    temporary.unlink()
                with resolved.open("rb") as source, temporary.open("wb") as destination:
                    shutil.copyfileobj(source, destination)
                temporary.chmod(stat.S_IRUSR | stat.S_IWUSR | stat.S_IXUSR | stat.S_IRGRP | stat.S_IXGRP | stat.S_IROTH | stat.S_IXOTH)
                subprocess.run(["xattr", "-c", str(temporary)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
                os.replace(temporary, target)
                copied[name] = resolved
                queue.append(resolved)
    print(f"Bundled {len(copied)} Node runtime dylibs")


if __name__ == "__main__":
    main()
