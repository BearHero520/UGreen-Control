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
import subprocess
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
    return relative.suffix.lower() in {".cgi", ".py", ".sh"} or relative.as_posix() in {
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
        mode = 0o755 if is_executable(relative, command_tree=command_tree) else 0o644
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
        PROJECT / "app" / "server" / "priv_helper.py",
        PROJECT / "app" / "server" / "priv_helper.sh",
        PROJECT / "app" / "server" / "priv_client.py",
        PROJECT / "app" / "server" / "priv_action.sh",
        PROJECT / "app" / "server" / "web_server.py",
        PROJECT / "app" / "server" / "web_server.sh",
        PROJECT / "app" / "server" / "lib" / "priv_drop.sh",
        PROJECT / "app" / "server" / "lib" / "logging.sh",
        PROJECT / "app" / "server" / "lib" / "fan_telemetry.sh",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "models" / "dx4600.so",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "models" / "dxp2800.so",
        PROJECT / "app" / "server" / "lib" / "ugreenctl" / "models" / "dxp8800.so",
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


def verify_package(
    package: Path,
    *,
    expected_checksum: str | None,
    expected_version: str,
    require_signature: bool = False,
) -> None:
    with tarfile.open(package, "r:gz") as outer:
        names = set(outer.getnames())
        normalized_names = {name.lstrip("./").rstrip("/") for name in names}
        required = {"app.tgz", "manifest", "LICENSE", "cmd", "config", "ICON.PNG", "ICON_256.PNG"}
        if not required.issubset(normalized_names):
            raise SystemExit("FPK 外层结构校验失败")

        def extract_outer(target_name: str) -> bytes:
            for member_name in (target_name, f"./{target_name}"):
                if member_name in names:
                    member = outer.extractfile(member_name)
                    if member is not None:
                        return member.read()
            raise SystemExit(f"FPK 缺少 {target_name}")

        app_data = extract_outer("app.tgz")
        manifest_data = extract_outer("manifest")
        actual_checksum = hashlib.md5(app_data).hexdigest()
        if expected_checksum is not None and actual_checksum != expected_checksum:
            raise SystemExit("FPK app.tgz 校验值不一致")
        checksum_match = re.search(rb"(?m)^checksum\s*=\s*([0-9a-fA-F]{32})\s*$", manifest_data)
        if not checksum_match or checksum_match.group(1).decode("ascii").lower() != actual_checksum:
            raise SystemExit("FPK manifest checksum 不一致")
        if read_version(manifest_data) != expected_version:
            raise SystemExit("FPK manifest version 不一致")

        if require_signature:
            for sig_file in ("META-INF/signature.json", "META-INF/checksums.json", "META-INF/developer.crt"):
                if sig_file not in normalized_names:
                    raise SystemExit(f"FPK 缺少开发者签名文件：{sig_file}")
            sig_payload = json.loads(extract_outer("META-INF/signature.json").decode("utf-8"))
            if not isinstance(sig_payload, dict) or not sig_payload:
                raise SystemExit("FPK META-INF/signature.json 内容无效")
            checksums_payload = json.loads(extract_outer("META-INF/checksums.json").decode("utf-8"))
            if not isinstance(checksums_payload, dict) or not checksums_payload:
                raise SystemExit("FPK META-INF/checksums.json 内容无效")
            cert_text = extract_outer("META-INF/developer.crt").decode("utf-8", errors="replace")
            if "BEGIN CERTIFICATE" not in cert_text:
                raise SystemExit("FPK META-INF/developer.crt 证书格式无效")

        with tarfile.open(fileobj=io.BytesIO(app_data), mode="r:gz") as app_archive:
            app_names = {name.lstrip("./").rstrip("/") for name in app_archive.getnames()}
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
                "server/priv_helper.py",
                "server/priv_helper.sh",
                "server/priv_client.py",
                "server/priv_action.sh",
                "server/web_server.py",
                "server/web_server.sh",
                "server/lib/priv_drop.sh",
                "server/lib/logging.sh",
                "server/lib/fan_telemetry.sh",
                "server/lib/ugreenctl/models/dx4600.so",
                "server/lib/ugreenctl/models/dxp2800.so",
                "server/lib/ugreenctl/models/dxp8800.so",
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
            if "server/http_api.sh" in app_names:
                raise SystemExit("FPK app.tgz 不应包含已废弃的 server/http_api.sh")


def stage_project_for_fnpack(stage_root: Path) -> Path:
    stage = stage_root / APP_NAME
    stage.mkdir(parents=True, exist_ok=True)
    for name in ("manifest", "LICENSE", "ICON.PNG", "ICON_256.PNG"):
        src = PROJECT / name
        dst = stage / name
        dst.write_bytes(normalized_bytes(src))
        if os.name != "nt":
            os.chmod(dst, 0o644)

    for sub, command_tree in (("cmd", True), ("config", False)):
        sub_src = PROJECT / sub
        for path in sorted(sub_src.rglob("*"), key=lambda item: item.as_posix()):
            relative = path.relative_to(sub_src)
            if ".git" in relative.parts:
                continue
            if path.is_symlink():
                raise SystemExit(f"暂不支持符号链接：{path}")
            dst = stage / sub / relative
            if path.is_dir():
                dst.mkdir(parents=True, exist_ok=True)
                continue
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(normalized_bytes(path))
            if os.name != "nt":
                os.chmod(dst, 0o755 if is_executable(relative, command_tree=command_tree) else 0o644)

    app_src = PROJECT / "app"
    for path in sorted(app_src.rglob("*"), key=lambda item: item.as_posix()):
        relative = path.relative_to(app_src)
        if ".git" in relative.parts or should_exclude_app_path(relative):
            continue
        if path.is_symlink():
            raise SystemExit(f"暂不支持符号链接：{path}")
        dst = stage / "app" / relative
        if path.is_dir():
            dst.mkdir(parents=True, exist_ok=True)
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(normalized_bytes(path))
        if os.name != "nt":
            os.chmod(dst, 0o755 if is_executable(relative, command_tree=False) else 0o644)

    if (ROOT / "README.md").is_file():
        readme_dst = stage / "app" / "README.md"
        readme_dst.write_bytes(normalized_bytes(ROOT / "README.md"))
        if os.name != "nt":
            os.chmod(readme_dst, 0o644)
    return stage


def build_with_fnpack(
    stage_dir: Path,
    work_out_dir: Path,
    *,
    fnpack_bin: str | None,
    key_path: Path | None,
    cert_path: Path | None,
) -> Path:
    resolved_fnpack = fnpack_bin or os.environ.get("FNOS_FNPACK") or shutil.which("fnpack")
    if not resolved_fnpack:
        raise SystemExit("启用 --sign 需要官方 fnpack (>= 1.3.4)，请先安装或通过 --fnpack 指定路径")
    cmd = [resolved_fnpack, "build", "-d", str(stage_dir)]
    if key_path is not None:
        cmd.extend(["--key", str(key_path)])
    if cert_path is not None:
        cmd.extend(["--cert", str(cert_path)])
    work_out_dir.mkdir(parents=True, exist_ok=True)
    completed = subprocess.run(cmd, cwd=str(work_out_dir), capture_output=True, text=True, check=False)
    combined = "\n".join(part for part in (completed.stdout, completed.stderr) if part).strip()
    if completed.returncode != 0 or "Packing failed" in combined:
        hint = ""
        if "Access is denied" in combined and "sync " in combined:
            hint = "\n提示：Windows 版 fnpack 1.3.3 存在文件 sync 句柄已知缺陷，请升级到 fnpack 1.3.4+ 或在 Linux/fnOS 环境执行签名打包。"
        raise SystemExit(f"fnpack 签名打包失败 (rc={completed.returncode})：\n{combined}{hint}")
    built = sorted(work_out_dir.glob("*.fpk"))
    if not built:
        built = sorted(stage_dir.glob("*.fpk"))
    if not built:
        raise SystemExit(f"fnpack 未生成 .fpk 文件：\n{combined}")
    return built[0]


def build(
    output_dir: Path,
    expected_version: str | None,
    *,
    sign: bool = False,
    fnpack_bin: str | None = None,
    key_path: Path | None = None,
    cert_path: Path | None = None,
) -> list[Path]:
    validate_project()
    epoch = source_epoch()
    source_manifest = normalized_bytes(PROJECT / "manifest")
    version = read_version(source_manifest)
    if expected_version and version != expected_version.removeprefix("v"):
        raise SystemExit(f"标签版本 {expected_version} 与 manifest 版本 {version} 不一致")

    if (key_path is None) != (cert_path is None):
        raise SystemExit("--key 与 --cert 必须同时指定，或同时省略以使用 fnpack cert import 导入的默认证书")

    output_dir.mkdir(parents=True, exist_ok=True)
    versioned = output_dir / f"{APP_NAME}-{version}.fpk"
    with tempfile.TemporaryDirectory(prefix="llled-fpk-") as temp_dir:
        temp_path = Path(temp_dir)
        if sign:
            stage_dir = stage_project_for_fnpack(temp_path / "stage")
            signed_fpk = build_with_fnpack(
                stage_dir,
                temp_path / "fnpack-out",
                fnpack_bin=fnpack_bin,
                key_path=key_path,
                cert_path=cert_path,
            )
            shutil.copyfile(signed_fpk, versioned)
            verify_package(
                versioned,
                expected_checksum=None,
                expected_version=version,
                require_signature=True,
            )
        else:
            app_tgz = temp_path / "app.tgz"

            def write_app(archive: tarfile.TarFile) -> None:
                add_tree(archive, PROJECT / "app", filter_app=True, epoch=epoch)
                if (ROOT / "README.md").is_file():
                    add_bytes(archive, "README.md", normalized_bytes(ROOT / "README.md"), mode=0o644, epoch=epoch)

            write_gzip_tar(app_tgz, write_app, epoch=epoch)
            app_data = app_tgz.read_bytes()
            checksum = hashlib.md5(app_data).hexdigest()
            packaged_manifest = manifest_with_checksum(source_manifest, checksum)

            def write_outer(archive: tarfile.TarFile) -> None:
                add_bytes(archive, "app.tgz", app_data, mode=0o644, epoch=epoch)
                add_bytes(archive, "LICENSE", normalized_bytes(PROJECT / "LICENSE"), mode=0o644, epoch=epoch)
                add_directory(archive, "cmd", epoch=epoch)
                add_tree(archive, PROJECT / "cmd", prefix="cmd", command_tree=True, epoch=epoch)
                add_directory(archive, "config", epoch=epoch)
                add_tree(archive, PROJECT / "config", prefix="config", epoch=epoch)
                add_bytes(archive, "ICON.PNG", (PROJECT / "ICON.PNG").read_bytes(), mode=0o644, epoch=epoch)
                add_bytes(archive, "ICON_256.PNG", (PROJECT / "ICON_256.PNG").read_bytes(), mode=0o644, epoch=epoch)
                add_bytes(archive, "manifest", packaged_manifest, mode=0o644, epoch=epoch)

            write_gzip_tar(versioned, write_outer, epoch=epoch)
            verify_package(
                versioned,
                expected_checksum=checksum,
                expected_version=version,
                require_signature=False,
            )

    canonical = output_dir / f"{APP_NAME}.fpk"
    shutil.copyfile(versioned, canonical)
    sha256 = hashlib.sha256(versioned.read_bytes()).hexdigest()
    checksum_file = output_dir / f"{APP_NAME}-{version}.fpk.sha256"
    checksum_file.write_text(f"{sha256}  {versioned.name}\n", encoding="utf-8", newline="\n")

    print(f"版本: {version}")
    print(f"签名: {'已签名 (fnpack)' if sign else '未签名 (本地测试包)'}")
    print(f"输出: {versioned}")
    print(f"固定名称: {canonical}")
    print(f"SHA256: {sha256}")
    return [versioned, canonical, checksum_file]


def main() -> None:
    parser = argparse.ArgumentParser(description="构建 fnOS FPK 安装包")
    parser.add_argument("--output-dir", type=Path, default=ROOT / "dist")
    parser.add_argument("--expect-version", help="要求与 manifest 一致的版本或 v 标签")
    parser.add_argument("--sign", action="store_true", help="调用官方 fnpack 使用开发者证书签名并校验 META-INF")
    parser.add_argument("--fnpack", help="指定 fnpack 可执行文件路径（默认从 PATH 或 FNOS_FNPACK 查找）")
    parser.add_argument("--key", type=Path, help="指定开发者私钥 developer.key（默认使用 fnpack 已导入证书）")
    parser.add_argument("--cert", type=Path, help="指定开发者证书 developer.crt（默认使用 fnpack 已导入证书）")
    args = parser.parse_args()
    key_path = args.key or (Path(os.environ["FNOS_SIGN_KEY"]) if os.environ.get("FNOS_SIGN_KEY") else None)
    cert_path = args.cert or (Path(os.environ["FNOS_SIGN_CERT"]) if os.environ.get("FNOS_SIGN_CERT") else None)
    sign = args.sign or (key_path is not None and cert_path is not None)
    build(
        args.output_dir.resolve(),
        args.expect_version,
        sign=sign,
        fnpack_bin=args.fnpack,
        key_path=key_path.resolve() if key_path else None,
        cert_path=cert_path.resolve() if cert_path else None,
    )


if __name__ == "__main__":
    main()
