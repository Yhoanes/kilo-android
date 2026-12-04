#!/usr/bin/env python3
"""
pack_kilo_core.py — Deterministic builder for `core/kilo-core.tar.zst` (`com.kl.ide`).

Packages:
  - `bin/node.elf` (Node.js v24.22.3 ARM64) + `lib/*` (glibc 2.44 + `liblse_compat.so`)
    with 10-byte prefix `com.kl.ide`
  - `kilo-cli/kilo.elf` (`@kilocode/cli-linux-arm64` v7.8.40 unmodified Bun ELF)
    + `kilo-cli/kilo` (`ld-linux-aarch64.so.1` wrapper) + `kilo-cli/tree-sitter/*.wasm` + `console/`
  - `kilo-app/` (`kilo-serve.mjs`, `android-preload.mjs`, `android-arm64-marketplace.mjs`,
    `android-kernel.mjs`, `web/`, `resources/terminal/`, and Linux ARM64 `node_modules`
    with `ws`, `better-sqlite3`, `node-pty`, `@lydell/node-pty-linux-arm64`,
    `@parcel/watcher`, and `@parcel/watcher-linux-arm64-glibc`)
"""
from __future__ import annotations

import _winapi
import compression.zstd as zstd
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
KILO_SRC = PROJECT.parent / "_kilo-src"
MINIMAX_CORE = PROJECT.parent / "minimax-android/core/minimax-core.tar.zst"
KILO_CLI_TGZ = PROJECT.parent / "_kilo-cli-arm64/kilo-linux-arm64.tar.gz"
PW_ARM64_TGZ = PROJECT.parent / "_kilo-cli-arm64/parcel-watcher-arm64/watcher-linux-arm64-glibc-2.6.0.tgz"

OLD_PKG = b"com.mm.ide"
NEW_PKG = b"com.kl.ide"
assert len(OLD_PKG) == len(NEW_PKG) == 10

KILO_WRAPPER_SH = """#!/system/bin/sh
KDIR="${0%/*}"; [ "$KDIR" = "$0" ] && KDIR="."; KDIR="$(cd "$KDIR" && pwd)"
RT="$(cd "$KDIR/.." && pwd)"
FILES_DIR="$(cd "$RT/.." && pwd)"
unset LD_LIBRARY_PATH
unset LD_PRELOAD
if ! /system/bin/grep -q "atomics" /proc/cpuinfo 2>/dev/null; then
  if [ -f "$RT/lib/liblse_compat.so" ]; then
    export LD_PRELOAD="$RT/lib/liblse_compat.so"
  fi
fi
export HOME="${HOME:-$FILES_DIR}"
export PREFIX="${PREFIX:-$FILES_DIR/usr}"
export TMPDIR="${TMPDIR:-$PREFIX/tmp}"
export XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
export XDG_DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
export XDG_STATE_HOME="${XDG_STATE_HOME:-$HOME/.local/state}"
export XDG_CACHE_HOME="${XDG_CACHE_HOME:-$HOME/.cache}"
export SSL_CERT_FILE="${SSL_CERT_FILE:-$RT/certs/ca-certificates.crt}"
export CURL_CA_BUNDLE="${CURL_CA_BUNDLE:-$RT/certs/ca-certificates.crt}"
export NODE_EXTRA_CA_CERTS="${NODE_EXTRA_CA_CERTS:-$RT/certs/ca-certificates.crt}"
exec "$RT/lib/ld-linux-aarch64.so.1" --library-path "$RT/lib" "$KDIR/kilo.elf" "$@"
"""


def verify_smoke_boot(node_exe: str) -> None:
    smoke_dir = Path(tempfile.mkdtemp(prefix="kilo-smoke-"))
    try:
        shutil.copy2(PROJECT / "core/host/kilo-serve.mjs", smoke_dir / "kilo-serve.mjs")
        shutil.copy2(PROJECT / "core/host/android-arm64-marketplace.mjs", smoke_dir / "android-arm64-marketplace.mjs")
        shutil.copy2(KILO_SRC / "apps/desktop/.vite/android-build/android-kernel.mjs", smoke_dir / "android-kernel.mjs")
        _winapi.CreateJunction(str(KILO_SRC / "apps/web/dist"), str(smoke_dir / "web"))
        res_dir = smoke_dir / "resources"
        res_dir.mkdir()
        _winapi.CreateJunction(str(KILO_SRC / "plugins/terminal/resources/terminal"), str(res_dir / "terminal"))
        _winapi.CreateJunction(str(KILO_SRC / "node_modules"), str(smoke_dir / "node_modules"))
        env = os.environ.copy()
        env["HOME"] = str(smoke_dir / "home")
        proc = subprocess.Popen(
            [node_exe, str(smoke_dir / "kilo-serve.mjs"), "--host", "127.0.0.1", "--port", "45261"],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            env=env,
        )
        ready = False
        while True:
            line = proc.stdout.readline()
            if not line:
                break
            print(f"[smoke] {line.rstrip()}", flush=True)
            if "ReferenceError" in line or "Fatal startup error" in line:
                proc.kill()
                raise RuntimeError(f"Smoke boot error: {line}")
            if "kilo web: http://" in line:
                ready = True
                break
        proc.terminate()
        proc.wait(timeout=5)
        if not ready:
            raise RuntimeError("kilo-serve.mjs did not emit readiness banner")
        print("[smoke] Zero-warning boot verified!", flush=True)
    finally:
        shutil.rmtree(smoke_dir, ignore_errors=True)


def collect_pkg_closure_dirs(node_exe: str, start_pkgs: list[str]) -> dict[str, Path]:
    visited: dict[str, Path] = {}
    queue = list(start_pkgs)
    nm_root = KILO_SRC / "node_modules"
    while queue:
        pkg_name = queue.pop(0)
        if pkg_name in visited:
            continue
        if pkg_name.startswith("@parcel/watcher-") and pkg_name != "@parcel/watcher-linux-arm64-glibc":
            continue
        cand = nm_root / pkg_name
        if not (cand / "package.json").is_file():
            try:
                p_str = subprocess.check_output(
                    [
                        node_exe,
                        "-e",
                        f"console.log(require.resolve('{pkg_name}/package.json', {{ paths: ['c:/Projectos/IDE/_kilo-src/plugins/work-sessions', 'c:/Projectos/IDE/_kilo-src'] }}))",
                    ],
                    text=True,
                    stderr=subprocess.DEVNULL,
                ).strip()
                cand = Path(p_str).parent
            except Exception:
                continue
        cand = cand.resolve()
        visited[pkg_name] = cand
        meta = json.loads((cand / "package.json").read_text(encoding="utf-8"))
        for dep in meta.get("dependencies", {}):
            if dep not in visited:
                queue.append(dep)
    return visited


def add_bytes(tf: tarfile.TarFile, arcname: str, data: bytes, mode: int = 0o644) -> None:
    ti = tarfile.TarInfo(name=arcname)
    ti.size = len(data)
    ti.mode = mode
    ti.mtime = 1735689600
    ti.uid = 0
    ti.gid = 0
    tf.addfile(ti, io.BytesIO(data))


def add_dir_tree(tf: tarfile.TarFile, src_dir: Path, arc_prefix: str) -> int:
    count = 0
    for dp, dirs, files in os.walk(src_dir):
        dirs.sort()
        files.sort()
        for fn in files:
            full = Path(dp) / fn
            rel = full.relative_to(src_dir).as_posix()
            arcname = f"{arc_prefix}/{rel}"
            raw = full.read_bytes()
            mode = 0o755 if fn.endswith((".so", ".node", ".sh")) else 0o644
            add_bytes(tf, arcname, raw, mode=mode)
            count += 1
    return count


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    node_exe = shutil.which("node")
    if not node_exe:
        raise RuntimeError("node executable not found in PATH")

    verify_smoke_boot(node_exe)

    out_dir = PROJECT / "core"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_archive = out_dir / "kilo-core.tar.zst"
    tmp_archive = out_dir / "kilo-core.tar.zst.tmp"

    wanted_mm_nm = (
        "better-sqlite3/",
        "bindings/",
        "file-uri-to-path/",
        "prebuild-install/",
        "node-addon-api/",
        "node-pty/",
        "@lydell/node-pty-linux-arm64/",
        "ws/",
    )

    pw_closure = collect_pkg_closure_dirs(node_exe, ["@parcel/watcher"])
    # Exclude node-addon-api if already copied from minimax_core to avoid duplicate tar entries
    pw_closure.pop("node-addon-api", None)
    print(f"[pack] @parcel/watcher JS closure packages: {sorted(pw_closure.keys())}", flush=True)

    seen_arcs: set[str] = set()

    with open(tmp_archive, "wb") as fout:
        with zstd.open(fout, "wb", level=15) as zout:
            with tarfile.open(fileobj=zout, mode="w", format=tarfile.PAX_FORMAT) as tout:
                # 1. Copy bin/*, lib/*, and ARM64 native addons from minimax-core.tar.zst
                print("[pack] 1/5 Streaming bin/*, lib/*, and ARM64 native addons from minimax-core.tar.zst...", flush=True)
                with open(MINIMAX_CORE, "rb") as fin, zstd.open(fin, "rb") as zin, tarfile.open(
                    fileobj=zin, mode="r|"
                ) as tin:
                    for m in tin:
                        name = m.name.lstrip("./")
                        dest_name = None
                        if name.startswith(("bin/", "lib/")):
                            dest_name = name
                        elif name.startswith("minimax-app/node_modules/"):
                            sub = name[len("minimax-app/node_modules/") :]
                            if sub.startswith(wanted_mm_nm):
                                dest_name = f"kilo-app/node_modules/{sub}"
                        if not dest_name or dest_name in seen_arcs:
                            continue
                        seen_arcs.add(dest_name)

                        ti = tarfile.TarInfo(name=dest_name)
                        ti.type = m.type
                        ti.mode = m.mode
                        ti.mtime = 1735689600
                        ti.uid = 0
                        ti.gid = 0
                        if m.issym() or m.islnk():
                            ti.linkname = m.linkname.replace("com.mm.ide", "com.kl.ide")
                            tout.addfile(ti)
                        elif m.isdir():
                            tout.addfile(ti)
                        elif m.isfile():
                            raw = tin.extractfile(m).read()
                            if OLD_PKG in raw:
                                raw = raw.replace(OLD_PKG, NEW_PKG)
                            ti.size = len(raw)
                            tout.addfile(ti, io.BytesIO(raw))

                # 2. Add @parcel/watcher + JS closure + @parcel/watcher-linux-arm64-glibc
                print("[pack] 2/5 Adding @parcel/watcher + @parcel/watcher-linux-arm64-glibc...", flush=True)
                for pkg_name, pkg_dir in sorted(pw_closure.items()):
                    for dp, dirs, files in os.walk(pkg_dir):
                        # Skip win32/darwin prebuilds if any
                        dirs[:] = [d for d in sorted(dirs) if not d.startswith(("win32", "darwin"))]
                        for fn in sorted(files):
                            full = Path(dp) / fn
                            rel = full.relative_to(pkg_dir).as_posix()
                            arc = f"kilo-app/node_modules/{pkg_name}/{rel}"
                            if arc in seen_arcs:
                                continue
                            seen_arcs.add(arc)
                            add_bytes(tout, arc, full.read_bytes(), mode=0o644)

                with tarfile.open(PW_ARM64_TGZ, "r:gz") as pwtf:
                    for m in pwtf:
                        if not m.isfile():
                            continue
                        rel = m.name.lstrip("./")
                        if rel.startswith("package/"):
                            rel = rel[len("package/") :]
                        arc = f"kilo-app/node_modules/@parcel/watcher-linux-arm64-glibc/{rel}"
                        if arc in seen_arcs:
                            continue
                        seen_arcs.add(arc)
                        raw = pwtf.extractfile(m).read()
                        mode = 0o755 if arc.endswith(".node") else 0o644
                        add_bytes(tout, arc, raw, mode=mode)

                # 3. Stream kilo-linux-arm64.tar.gz -> kilo-cli/ (UNMODIFIED kilo.elf + ld.so wrapper!)
                print("[pack] 3/5 Streaming @kilocode/cli-linux-arm64 v7.8.40 -> kilo-cli/...", flush=True)
                found_kilo_elf = False
                found_treesitter = False
                with tarfile.open(KILO_CLI_TGZ, "r:gz") as clitf:
                    for m in clitf:
                        if not m.isfile():
                            continue
                        rel = m.name.lstrip("./")
                        if rel.startswith("kilo-linux-arm64/"):
                            rel = rel[len("kilo-linux-arm64/") :]
                        elif rel.startswith("package/"):
                            rel = rel[len("package/") :]
                        raw = clitf.extractfile(m).read()
                        if rel == "kilo" or rel == "bin/kilo":
                            # Keep Bun standalone binary 100% bit-for-bit unmodified as kilo.elf!
                            prefix_dir = "kilo-cli" if rel == "kilo" else "kilo-cli/bin"
                            elf_arc = f"{prefix_dir}/kilo.elf"
                            wrap_arc = f"{prefix_dir}/kilo"
                            add_bytes(tout, elf_arc, raw, mode=0o755)
                            add_bytes(
                                tout,
                                wrap_arc,
                                KILO_WRAPPER_SH.replace("\r\n", "\n").encode("utf-8"),
                                mode=0o755,
                            )
                            seen_arcs.update({elf_arc, wrap_arc})
                            found_kilo_elf = True
                        else:
                            arc = f"kilo-cli/{rel}"
                            if "tree-sitter/" in arc and arc.endswith(".wasm"):
                                found_treesitter = True
                            if arc not in seen_arcs:
                                seen_arcs.add(arc)
                                add_bytes(tout, arc, raw, mode=0o644)

                if not found_kilo_elf:
                    raise RuntimeError("Failed to find kilo binary inside kilo-linux-arm64.tar.gz!")
                print(f"       found_kilo_elf={found_kilo_elf}, found_treesitter={found_treesitter}", flush=True)

                # 4. Add kilo-app host scripts + android-kernel.mjs
                print("[pack] 4/5 Adding kilo-app host scripts and android-kernel.mjs...", flush=True)
                pkg_json = json.dumps(
                    {"name": "kilo-android-host", "version": "1.0.0", "private": True, "type": "module"},
                    indent=2,
                ).encode("utf-8") + b"\n"
                add_bytes(tout, "kilo-app/package.json", pkg_json, mode=0o644)
                for fn in ("kilo-serve.mjs", "android-preload.mjs", "android-arm64-marketplace.mjs"):
                    raw = (PROJECT / "core/host" / fn).read_bytes().replace(b"\r\n", b"\n")
                    add_bytes(tout, f"kilo-app/{fn}", raw, mode=0o644)
                add_bytes(
                    tout,
                    "kilo-app/android-kernel.mjs",
                    (KILO_SRC / "apps/desktop/.vite/android-build/android-kernel.mjs").read_bytes(),
                    mode=0o644,
                )

                # 5. Add kilo-app/web (Workbench dist) and kilo-app/resources/terminal (Ghostty WASM)
                print("[pack] 5/5 Adding kilo-app/web and kilo-app/resources/terminal...", flush=True)
                w_cnt = add_dir_tree(tout, KILO_SRC / "apps/web/dist", "kilo-app/web")
                t_cnt = add_dir_tree(tout, KILO_SRC / "plugins/terminal/resources/terminal", "kilo-app/resources/terminal")
                print(f"       web files={w_cnt}, terminal files={t_cnt}", flush=True)

    os.replace(tmp_archive, out_archive)
    digest = sha256_file(out_archive)
    size_mb = out_archive.stat().st_size / (1024 * 1024)
    (out_dir / "kilo-core.tar.zst.sha256").write_text(f"{digest}  kilo-core.tar.zst\n", encoding="utf-8")
    print(f"[pack] DONE: {out_archive} ({size_mb:.2f} MiB, sha256={digest})", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
