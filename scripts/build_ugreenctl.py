#!/usr/bin/env python3
"""Import the pinned Almighty Release after hash, ELF and isolated CLI validation."""
from __future__ import annotations
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import subprocess
import sys
import tarfile
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
SERVER = ROOT / 'App.Native.UGreenLED/app/server'
SOURCE = ROOT.parent / 'UGREEN-NAS-Hardware'
LOCK_FILE = Path(__file__).with_name('hardware-release.json')
PROGRAMS = ('ugreenctl', 'ugreenctl-fand', 'ugreen_leds_cli', 'ugreenctl-ledd')
MODELS = ('dx4600', 'dxp2800', 'dxp4800', 'dxp4800plus', 'dxp4800s', 'dxp480tplus', 'dxp6800pro', 'dxp6800plus', 'dxp6800', 'dxp8800', 'dxp8800plus', 'dxp8800pro', 'dxp4800gt', 'idx6012')

def digest(data):
    return hashlib.sha256(data).hexdigest()

def checked(path, expected):
    data = path.read_bytes()
    if digest(data) != expected:
        raise ValueError(f'SHA256 mismatch: {path.name}')
    return data

def validate_release(directory, lock, *, models=MODELS):
    checked(directory / lock['archive'], lock['archive_sha256'])
    raw = checked(directory / lock['manifest'], lock['manifest_sha256'])
    sums = checked(directory / 'SHA256SUMS', lock['checksums_sha256']).decode('ascii')
    entries = {line.split()[1].lstrip('*'): line.split()[0] for line in sums.splitlines() if line.strip()}
    for key in ('archive', 'manifest'):
        if entries.get(lock[key]) != lock[key + '_sha256']:
            raise ValueError('Release checksum list mismatch')
    manifest = json.loads(raw)
    if manifest['architecture'] != 'x86_64' or manifest['branch'] != 'Almighty':
        raise ValueError('Expected Almighty x86_64 release')
    files = {}
    prefix = manifest['package'] + '/'
    with tarfile.open(directory / lock['archive'], 'r:gz') as archive:
        for member in archive:
            path = PurePosixPath(member.name)
            if (not member.name.startswith(prefix) or path.is_absolute() or '..' in path.parts
                    or '\\' in member.name or ':' in member.name or not member.isfile()):
                raise ValueError(f'Unsafe archive member: {member.name}')
            name = member.name[len(prefix):]
            if name in files:
                raise ValueError(f'Duplicate archive member: {name}')
            files[name] = archive.extractfile(member).read()
    if files.get('manifest.json') != raw:
        raise ValueError('Embedded manifest mismatch')
    listed = {item['path'] for item in manifest['files']}
    for item in manifest['files']:
        data = files.get(item['path'])
        if data is None or len(data) != item['size'] or digest(data) != item['sha256']:
            raise ValueError(f'Payload mismatch: {item["path"]}')
    for name in [*(f'usr/local/bin/{p}' for p in PROGRAMS), *(f'usr/local/lib/ugreenctl/models/{m}.so' for m in models)]:
        if name not in listed:
            raise ValueError(f'Missing required artifact: {name}')
        data = files[name]
        if (len(data) < 64 or data[:7] != b'\x7fELF\x02\x01\x01'
                or int.from_bytes(data[18:20], 'little') != 62
                or int.from_bytes(data[16:18], 'little') not in ((3,) if name.endswith('.so') else (2, 3))):
            raise ValueError(f'Wrong ELF type or architecture: {name}')
    return manifest, files

def smoke_test(files, runtime_root):
    with tempfile.TemporaryDirectory(prefix='almighty-release-') as temporary:
        stage = Path(temporary)
        (stage / 'models').mkdir()
        for program in PROGRAMS:
            p = stage / program
            p.write_bytes(files[f'usr/local/bin/{program}'])
            p.chmod(0o755)
        for model in MODELS:
            (stage / 'models' / f'{model}.so').write_bytes(files[f'usr/local/lib/ugreenctl/models/{model}.so'])
        def run(program, args, expected=0):
            command = [str(stage / program), *args]
            if os.name == 'nt':
                if runtime_root is None:
                    raise ValueError('Windows import requires --runtime-root')
                command = [sys.executable, str(SOURCE / 'tools/testing/run_linux.py'), '--runtime-root', str(runtime_root), *command]
            result = subprocess.run(command, capture_output=True, text=True, timeout=90)
            if result.returncode != expected:
                raise ValueError(f'{program} smoke test failed: {result.stdout} {result.stderr}')
            return result.stdout + result.stderr
        models = run('ugreenctl', ['--plugin-dir', '/work/models' if os.name == 'nt' else str(stage / 'models'), 'models'])
        if set(MODELS) - {line.split()[0] for line in models.splitlines() if line.strip()}:
            raise ValueError('Not all ten plugins loaded')
        if '--apply' not in run('ugreen_leds_cli', ['--help']):
            raise ValueError('Unexpected LED compatibility CLI')
        run('ugreenctl-ledd', ['--help'])
        if 'Usage: ugreenctl-fand' not in run('ugreenctl-fand', ['--help'], expected=1):
            raise ValueError('Unexpected fan daemon')

def install_release(manifest, files, lock, server=SERVER):
    record = {'branch': 'Almighty', 'revision': lock['commit'], 'release_tag': lock['tag'],
              'archive_sha256': lock['archive_sha256'], 'architecture': 'x86_64',
              'status': manifest['status'], 'files': {}}
    if lock.get('source_type') in ('local-artifact', 'application-local-artifact'):
        extension = manifest['local_extension']
        record['base_revision'] = lock['commit']
        record['revision'] = 'local-source-sha256:' + digest(
            json.dumps(extension['source_sha256'], sort_keys=True).encode('utf-8'))
    for key in ('repository', 'source_type', 'artifact_commit', 'artifact_path'):
        if key in lock:
            record[key] = lock[key]
    payloads = {}
    existing_cli = server / 'bin/ugreen_leds_cli'
    compat_wrapper = b''
    if existing_cli.is_file():
        candidate = existing_cli.read_bytes().replace(b'\r\n', b'\n')
        if candidate.startswith(b'#!/bin/bash\n# Compatibility entry point'):
            compat_wrapper = candidate
    for program in PROGRAMS:
        payloads[f'bin/{program}'] = files[f'usr/local/bin/{program}']
        record['files'][program] = digest(payloads[f'bin/{program}'])
    if compat_wrapper:
        payloads['bin/ugreen_leds_cli.compat'] = payloads['bin/ugreen_leds_cli']
        payloads['bin/ugreen_leds_cli'] = compat_wrapper
        record['files']['ugreen_leds_cli'] = digest(compat_wrapper)
    for model in MODELS:
        name = f'models/{model}.so'
        payloads[f'lib/ugreenctl/{name}'] = files[f'usr/local/lib/ugreenctl/{name}']
        record['files'][name] = digest(payloads[f'lib/ugreenctl/{name}'])
    prefix = 'usr/local/share/doc/ugreenctl/'
    for name, data in files.items():
        if name.startswith(prefix):
            payloads['lib/ugreenctl/upstream/' + name[len(prefix):]] = data
    payloads['lib/ugreenctl/release-manifest.json'] = files['manifest.json']
    payloads['bin/ugreen_leds_cli.sha256'] = (record['files']['ugreen_leds_cli'] + '  ugreen_leds_cli\n').encode('ascii')
    for name, data in payloads.items():
        target = server / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        target.chmod(0o755 if name.startswith('bin/') and not name.endswith('.sha256') else 0o644)
    for old in (server / 'lib/ugreenctl/models').glob('*.so'):
        if old.stem not in MODELS:
            old.unlink()
    # Written last: incomplete imports fail the packaging receipt check.
    (server / 'lib/ugreenctl/build-info.json').write_text(json.dumps(record, indent=2) + '\n', encoding='utf-8')

def download_assets(lock, directory):
    if lock.get('source_type') in ('local-artifact', 'application-local-artifact'):
        owner = ROOT if lock['source_type'] == 'application-local-artifact' else SOURCE
        source = (owner / lock['artifact_path']).resolve()
        if not source.is_relative_to(owner.resolve()):
            raise ValueError('Local artifact path escapes its owning repository')
        for name in (lock['archive'], lock['manifest'], 'SHA256SUMS'):
            (directory / name).write_bytes((source / name).read_bytes())
    elif lock.get('source_type') == 'git-artifact':
        # Read immutable Git content, never the moving branch head.
        for name in (lock['archive'], lock['manifest'], 'SHA256SUMS'):
            url = f"https://raw.githubusercontent.com/{lock['repository']}/{lock['artifact_commit']}/{lock['artifact_path']}/{name}"
            with urllib.request.urlopen(url, timeout=90) as response:
                data = response.read()
            (directory / name).write_bytes(data)
    else:
        subprocess.run(['gh', 'release', 'download', lock['tag'], '--repo', lock['repository'],
                        '--dir', str(directory), '--pattern', lock['archive'], '--pattern', lock['manifest'],
                        '--pattern', 'SHA256SUMS'], check=True)

def verify_committed(server=SERVER):
    """Verify the committed hardware payload against its import receipt.

    CI has no access to the local pinned Almighty artifact, so it must not
    re-import the release. Instead it checks that every committed binary and
    model plugin still matches the immutable digests recorded by
    install_release(), plus the compatibility wrapper checksum file.
    """
    receipt_path = server / 'lib/ugreenctl/build-info.json'
    if not receipt_path.is_file():
        raise SystemExit('缺少已提交载荷回执: lib/ugreenctl/build-info.json')
    receipt = json.loads(receipt_path.read_text(encoding='utf-8'))
    files = receipt.get('files') or {}
    if not files:
        raise SystemExit('载荷回执缺少文件摘要')
    for name, expected in files.items():
        path = server / ('lib/ugreenctl' if name.startswith('models/') else 'bin') / name
        if not path.is_file():
            raise SystemExit(f'缺少已提交载荷: {path.relative_to(server)}')
        if digest(path.read_bytes()) != expected:
            raise SystemExit(f'已提交载荷摘要不一致: {path.relative_to(server)}')
    wrapper = server / 'bin/ugreen_leds_cli'
    sha_file = server / 'bin/ugreen_leds_cli.sha256'
    if sha_file.is_file():
        recorded = (sha_file.read_text(encoding='ascii').split() or [''])[0]
        if recorded != digest(wrapper.read_bytes()):
            raise SystemExit('ugreen_leds_cli.sha256 与兼容入口摘要不一致')
    print(f'Verified committed payload: {len(files)} files, all receipt digests match')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--asset-dir', type=Path)
    parser.add_argument('--runtime-root', type=Path, default=SOURCE / 'firmware-inbox/work/almighty-tools' if os.name == 'nt' else None)
    parser.add_argument('--check-only', action='store_true')
    parser.add_argument('--verify-committed', action='store_true',
                        help='只校验已提交载荷与导入回执，不读取本地 Almighty 产物（CI 用）')
    args = parser.parse_args()
    if args.verify_committed:
        if args.asset_dir is not None or args.check_only:
            parser.error('--verify-committed 不能与其他导入选项同时使用')
        verify_committed()
        return
    lock = json.loads(LOCK_FILE.read_text(encoding='utf-8'))
    with tempfile.TemporaryDirectory(prefix='almighty-download-') as temporary:
        directory = args.asset_dir or Path(temporary)
        if args.asset_dir is None:
            download_assets(lock, directory)
        manifest, files = validate_release(directory, lock)
        smoke_test(files, args.runtime_root)
        if not args.check_only:
            install_release(manifest, files, lock)
        print(f'Validated {lock["tag"]}: {len(PROGRAMS)} programs, {len(MODELS)} plugins, all manifest payload hashes')

if __name__ == '__main__':
    main()
