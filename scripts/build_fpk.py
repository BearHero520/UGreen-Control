#!/usr/bin/env python3
"""在任意 Python 3 环境中构建兼容 fnOS 的 FPK 安装包。"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import os
import re
import shutil
import tarfile
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
PROJECT = ROOT / "App.Native.UGreenLED"
APP_NAME = "App.Native.UGreenLED"
TEXT_SUFFIXES = {".c", ".cgi", ".conf", ".css", ".h", ".html", ".js", ".md", ".py", ".sh"}
TEXT_NAMES = {
    "config",
    "manifest",
    "privilege",
    "resource",
    "config_callback",
    "config_init",
    "install_callback",
    "install_init",
    "main",
    "Makefile",
    "uninstall_callback",
    "uninstall_init",
    "upgrade_callback",
    "upgrade_init",
}


def source_epoch() -> int:
    raw = os.environ.get("SOURCE_DATE_EPOCH", "0")
    try:
        return max(0, int(raw))
    except ValueError as exc:
        raise SystemExit("SOURCE_DATE_EPOCH 必须是整数") from exc


def normalized_bytes(path: Path) -> bytes:
    data = path.read_bytes()
    if path.suffix.lower() in TEXT_SUFFIXES or path.name in TEXT_NAMES:
        data = data.replace(b"\r\n", b"\n")
    return data


def add_bytes(
    archive: tarfile.TarFile,
    arcname: str,
    data: bytes,
    *,
    mode: int,
    epoch: int,
) -> None:
    info = tarfile.TarInfo(arcname)
    info.size = len(data)
    info.mode = mode
    info.uid = 0
    info.gid = 0
    info.uname = "root"
    info.gname = "root"
    info.mtime = epoch
    archive.addfile(info, io.BytesIO(data))


def add_directory(archive: tarfile.TarFile, arcname: str, *, epoch: int) -> None:
    info = tarfile.TarInfo(arcname.rstrip("/") + "/")
    info.type = tarfile.DIRTYPE
    info.mode = 0o755
    info.uid = 0
    info.gid = 0
    info.uname = "root"
    info.gname = "root"
    info.mtime = epoch
    archive.addfile(info)


def is_executable(relative: Path, *, command_tree: bool) -> bool:
    if command_tree:
        return True
    return relative.suffix.lower() in {".cgi", ".sh"} or relative.as_posix() in {
        "server/bin/ugreen_leds_cli",
        "server/bin/ugreen_leds_cli.compat",
        "server/bin/ugreenctl",
        "server/bin/ugreenctl-fand",
        "server/bin/ugreenctl-ledd",
    }


def should_exclude_app_path(relative: Path) -> bool:
    posix = relative.as_posix()
    if posix.startswith("server/vendor/"):
        return posix not in {
            "server/vendor",
            "server/vendor/UGREEN-NAS-Hardware",
            "server/vendor/UGREEN-NAS-Hardware/LICENSE",
        }
    if posix.startswith("server/lib/ugreenctl/upstream/"):
        return posix not in {
            "server/lib/ugreenctl/upstream",
            "server/lib/ugreenctl/upstream/docs",
            "server/lib/ugreenctl/upstream/docs/FAN_CURVE.md",
            "server/lib/ugreenctl/upstream/models",
            "server/lib/ugreenctl/upstream/models/dxp4800gt-fan-curve.json",
        }
    if posix == "www/vendor" or posix.startswith("www/vendor/"):
        return True
    return False


def add_tree(
    archive: tarfile.TarFile,
    source: Path,
    *,
    prefix: str = "",
    command_tree: bool = False,
    filter_app: bool = False,
    epoch: int,
) -> None:
    for path in sorted(source.rglob("*"), key=lambda item: item.as_posix()):
        relative = path.relative_to(source)
        if ".git" in relative.parts:
            continue
        if filter_app and should_exclude_app_path(relative):
            continue
        arcname = "/".join(part for part in (prefix, relative.as_posix()) if part)
        if path.is_symlink():
            raise SystemExit(f"暂不支持符号链接：{path}")
        if path.is_dir():
            add_directory(archive, arcname, epoch=epoch)
            continue
        mode = 0o711 if is_executable(relative, command_tree=command_tree) else 0o600
        add_bytes(archive, arcname, normalized_bytes(path), mode=mode, epoch=epoch)


def write_gzip_tar(path: Path, writer, *, epoch: int) -> None:
    with path.open("wb") as raw:
        with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=epoch) as compressed:
            with tarfile.open(fileobj=compressed, mode="w", format=tarfile.GNU_FORMAT) as archive:
                writer(archive)


def read_version(manifest: bytes) -> str:
    match = re.search(rb"(?m)^version\s*=\s*([^\s]+)\s*$", manifest)
    if not match:
        raise SystemExit("manifest 缺少 version 字段")
    return match.group(1).decode("utf-8")


def manifest_with_checksum(source: bytes, checksum: str) -> bytes:
    text = source.decode("utf-8").replace("\r\n", "\n")
    text = re.sub(r"(?m)^checksum\s*=.*\n?", "", text).rstrip("\n")
    return f"{text}\nchecksum              = {checksum}\n".encode("utf-8")


def validate_project() -> None:
    required = [
        PROJECT / "app",
        PROJECT / "cmd",
        PROJECT / "config",
        PROJECT / "manifest",
        PROJECT / "LICENSE",
        PROJECT / "ICON.PNG",
        PROJECT / "ICON_256.PNG",
        PROJECT / "app" / "server" / "bin" / "ugreen_leds_cli",
        PROJECT / "app" / "server" / "bin" / "ugreen_leds_cli.compat",
        PROJECT / "app" / "server" / "bin" / "ugreen_leds_cli.sha256",
        PROJECT / "app" / "server" / "bin" / "ugreenctl",
        PROJECT / "app" / "server" / "bin" / "ugreenctl-fand",
        PROJECT / "app" / "server" / "bin" / "ugreenctl-ledd",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "release-manifest.json",
        PROJECT / "app" / "server" / "fan_telemetry_daemon.sh",
        PROJECT / "app" / "server" / "nas_hardware_collect.sh",
        PROJECT / "app" / "server" / "lib" / "logging.sh",
        PROJECT / "app" / "server" / "lib" / "fan_telemetry.sh",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "models" / "dx4600.so",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "models" / "dxp2800.so",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "models" / "dxp8800plus.so",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "models" / "dxp8800pro.so",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "models" / "dxp4800gt.so",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "models" / "idx6012.so",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "upstream" / "models" / "dxp4800gt-fan-curve.json",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "build-info.json",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "models" / "dxp4800.so",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "models" / "dxp4800plus.so",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "models" / "dxp4800s.so",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "models" / "dxp480tplus.so",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "models" / "dxp6800pro.so",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "models" / "dxp6800plus.so",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "models" / "dxp6800.so",
        PROJECT / "app" / "server" / "vendor" / "UGREEN-NAS-Hardware" / "LICENSE",
    ]
    missing = [str(path.relative_to(ROOT)) for path in required if not path.exists()]
    if missing:
        raise SystemExit("缺少打包文件：" + ", ".join(missing))
    # Ignored binaries survive git branch switches. Reject plugins from another
    # model branch rather than silently shipping them in this branch's package.
    model_dir = PROJECT / "app" / "server" / "lib" / "ugreenctl" / "models"
    allowed_models = {path.name for path in required if path.parent == model_dir}
    unexpected_models = sorted(path.name for path in model_dir.glob("*.so") if path.name not in allowed_models)
    if unexpected_models:
        raise SystemExit("存在非当前分支的机型插件，请重新构建硬件组件：" + ", ".join(unexpected_models))
    metadata = json.loads((model_dir.parent / "build-info.json").read_text(encoding="utf-8"))
    expected_artifacts = {"ugreenctl", "ugreenctl-fand", "ugreen_leds_cli", "ugreenctl-ledd"} | {f"models/{name}" for name in allowed_models}
    if metadata.get("branch", "").lower() != "almighty" or set(metadata.get("files", {})) != expected_artifacts:
        raise SystemExit("Almighty 硬件构建记录不完整，请重新导入构建")
    lock = json.loads((ROOT / "scripts/hardware-release.json").read_text(encoding="utf-8"))
    if metadata.get("release_tag") != lock["tag"] or metadata.get("archive_sha256") != lock["archive_sha256"]:
        raise SystemExit("Hardware payload is not the pinned Almighty Release")
    release_manifest = model_dir.parent / "release-manifest.json"
    if hashlib.sha256(release_manifest.read_bytes()).hexdigest() != lock["manifest_sha256"]:
        raise SystemExit("Almighty release manifest SHA256 mismatch")
    published = json.loads(release_manifest.read_text(encoding="utf-8"))
    published_hashes = {item["path"]: item["sha256"] for item in published["files"]}
    local_cli_adapter = (PROJECT / "app" / "server" / "bin" / "ugreen_leds_cli").read_text(encoding="utf-8").startswith("#!/bin/bash\n# Compatibility entry point")
    for name, value in metadata["files"].items():
        upstream = "usr/local/lib/ugreenctl/" + name if name.startswith("models/") else "usr/local/bin/" + name
        if published_hashes.get(upstream) != value:
            if name == "ugreen_leds_cli" and local_cli_adapter:
                continue
            raise SystemExit(f"Payload receipt differs from pinned release: {name}")
    for name, digest in metadata["files"].items():
        artifact = model_dir.parent / name if name.startswith("models/") else PROJECT / "app" / "server" / "bin" / name
        if hashlib.sha256(artifact.read_bytes()).hexdigest() != digest:
            raise SystemExit(f"Almighty 硬件构建 SHA256 不匹配：{name}")
    cli = PROJECT / "app" / "server" / "bin" / "ugreen_leds_cli"
    cli_hash_file = cli.with_name(f"{cli.name}.sha256")
    expected = cli_hash_file.read_text(encoding="ascii").split(maxsplit=1)[0].lower()
    if not re.fullmatch(r"[0-9a-f]{64}", expected):
        raise SystemExit("内置 ugreen_leds_cli SHA256 清单格式无效")
    if hashlib.sha256(cli.read_bytes()).hexdigest() != expected:
        raise SystemExit("内置 ugreen_leds_cli SHA256 不匹配")


def verify_package(package: Path, *, expected_checksum: str, expected_version: str) -> None:
    with tarfile.open(package, "r:gz") as outer:
        names = set(outer.getnames())
        required = {"app.tgz", "manifest", "LICENSE", "cmd", "config", "ICON.PNG", "ICON_256.PNG"}
        if not required.issubset(names):
            raise SystemExit("FPK 外层结构校验失败")
        app_member = outer.extractfile("app.tgz")
        manifest_member = outer.extractfile("manifest")
        if app_member is None or manifest_member is None:
            raise SystemExit("FPK 缺少 app.tgz 或 manifest")
        app_data = app_member.read()
        manifest_data = manifest_member.read()
        if hashlib.md5(app_data).hexdigest() != expected_checksum:
            raise SystemExit("FPK app.tgz 校验值不一致")
        if f"checksum              = {expected_checksum}".encode() not in manifest_data:
            raise SystemExit("FPK manifest checksum 不一致")
        if read_version(manifest_data) != expected_version:
            raise SystemExit("FPK manifest version 不一致")
        with tarfile.open(fileobj=io.BytesIO(app_data), mode="r:gz") as app_archive:
            app_names = set(app_archive.getnames())
            if not {
                "server",
                "ui",
                "www",
                "server/bin/ugreen_leds_cli",
                "server/bin/ugreen_leds_cli.compat",
                "server/bin/ugreen_leds_cli.sha256",
                "server/bin/ugreenctl",
                "server/bin/ugreenctl-fand",
        "server/bin/ugreenctl-ledd",
                "server/fan_telemetry_daemon.sh",
                "server/nas_hardware_collect.sh",
                "server/lib/logging.sh",
                "server/lib/fan_telemetry.sh",
                "server/lib/ugreenctl/models/dx4600.so",
                "server/lib/ugreenctl/models/dxp2800.so",
                "server/lib/ugreenctl/models/dxp8800plus.so",
                "server/lib/ugreenctl/models/dxp8800pro.so",
                "server/lib/ugreenctl/models/dxp4800gt.so",
                "server/lib/ugreenctl/upstream/models/dxp4800gt-fan-curve.json",
                "server/lib/ugreenctl/build-info.json",
                "server/lib/ugreenctl/models/dxp4800.so",
                "server/lib/ugreenctl/models/dxp4800plus.so",
                "server/lib/ugreenctl/models/dxp4800s.so",
                "server/lib/ugreenctl/models/dxp480tplus.so",
                "server/lib/ugreenctl/models/dxp6800pro.so",
                "server/lib/ugreenctl/models/dxp6800plus.so",
                "server/lib/ugreenctl/models/dxp6800.so",
                "server/vendor/UGREEN-NAS-Hardware/LICENSE",
            }.issubset(app_names):
                raise SystemExit("FPK app.tgz 结构校验失败")


def build(output_dir: Path, expected_version: str | None) -> list[Path]:
    validate_project()
    epoch = source_epoch()
    source_manifest = normalized_bytes(PROJECT / "manifest")
    version = read_version(source_manifest)
    if expected_version and version != expected_version.removeprefix("v"):
        raise SystemExit(f"标签版本 {expected_version} 与 manifest 版本 {version} 不一致")

    output_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="llled-fpk-") as temp_dir:
        app_tgz = Path(temp_dir) / "app.tgz"

        def write_app(archive: tarfile.TarFile) -> None:
            add_tree(archive, PROJECT / "app", filter_app=True, epoch=epoch)
            if (ROOT / "README.md").is_file():
                add_bytes(archive, "README.md", normalized_bytes(ROOT / "README.md"), mode=0o600, epoch=epoch)

        write_gzip_tar(app_tgz, write_app, epoch=epoch)
        app_data = app_tgz.read_bytes()
        checksum = hashlib.md5(app_data).hexdigest()
        packaged_manifest = manifest_with_checksum(source_manifest, checksum)
        versioned = output_dir / f"{APP_NAME}-{version}.fpk"

        def write_outer(archive: tarfile.TarFile) -> None:
            add_bytes(archive, "app.tgz", app_data, mode=0o600, epoch=epoch)
            add_bytes(archive, "LICENSE", normalized_bytes(PROJECT / "LICENSE"), mode=0o600, epoch=epoch)
            add_directory(archive, "cmd", epoch=epoch)
            add_tree(archive, PROJECT / "cmd", prefix="cmd", command_tree=True, epoch=epoch)
            add_directory(archive, "config", epoch=epoch)
            add_tree(archive, PROJECT / "config", prefix="config", epoch=epoch)
            add_bytes(archive, "ICON.PNG", (PROJECT / "ICON.PNG").read_bytes(), mode=0o600, epoch=epoch)
            add_bytes(archive, "ICON_256.PNG", (PROJECT / "ICON_256.PNG").read_bytes(), mode=0o600, epoch=epoch)
            add_bytes(archive, "manifest", packaged_manifest, mode=0o600, epoch=epoch)

        write_gzip_tar(versioned, write_outer, epoch=epoch)
        verify_package(versioned, expected_checksum=checksum, expected_version=version)

    canonical = output_dir / f"{APP_NAME}.fpk"
    shutil.copyfile(versioned, canonical)
    sha256 = hashlib.sha256(versioned.read_bytes()).hexdigest()
    checksum_file = output_dir / f"{APP_NAME}-{version}.fpk.sha256"
    checksum_file.write_text(f"{sha256}  {versioned.name}\n", encoding="utf-8", newline="\n")

    print(f"版本: {version}")
    print(f"输出: {versioned}")
    print(f"固定名称: {canonical}")
    print(f"SHA256: {sha256}")
    return [versioned, canonical, checksum_file]


def main() -> None:
    parser = argparse.ArgumentParser(description="构建 fnOS FPK 安装包")
    parser.add_argument("--output-dir", type=Path, default=ROOT / "dist")
    parser.add_argument("--expect-version", help="要求与 manifest 一致的版本或 v 标签")
    args = parser.parse_args()
    build(args.output_dir.resolve(), args.expect_version)


if __name__ == "__main__":
    main()
