"""CR-028 / T-048: private, validated Python 3.13 x86_64 Lambda ZIP.

Only installed production dependencies, app/ and the public RDS CA are copied.
Configuration values, credentials and private state never enter the archive.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import ssl
import stat
import sys
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

from repository_secrets import redact

ROOT = Path(__file__).resolve().parents[1]
MAX_UNCOMPRESSED = 250 * 1024 * 1024
_ERROR = "Lambda 배포 패키지의 경로·파일·용량을 확인하세요. 설정값은 출력하지 않습니다."
_SKIP = {"__pycache__", "tests", "test", ".pytest_cache", "bin", ".agents", ".github", ".git", ".keep"}
_FORBIDDEN = {"credentials", "credentials.json", "secrets.json", "secret.json", "id_rsa", "id_ed25519", ".npmrc", ".pypirc"}
_REQUIRED = {"fastapi", "pydantic", "pymysql", "mangum", "boto3", "botocore"}
_PRIVATE_KEY = re.compile(rb"(?m)^[ \t]*-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")


def _safe_path(path: Path) -> Path:
    """Reject links before resolving, including ancestor directories."""
    path = Path(path).absolute()
    if any(part.is_symlink() for part in (path, *path.parents)):
        raise ValueError(_ERROR)
    return path.resolve()


def _certificate(content: bytes) -> None:
    if _PRIVATE_KEY.search(content):
        raise ValueError(_ERROR)
    try:
        ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT).load_verify_locations(cadata=content.decode("ascii"))
    except (ValueError, UnicodeError, ssl.SSLError):
        raise ValueError(_ERROR) from None


def _native(name: str, content: bytes) -> None:
    suffix = PurePosixPath(name).suffix.lower()
    if suffix in {".dylib", ".pyd", ".dll"}:
        raise ValueError(_ERROR)
    if suffix == ".so":
        # Linux ELF64 little-endian EM_X86_64, independent of the build host.
        if len(content) < 20 or content[:6] != b"\x7fELF\x02\x01" or content[18:20] != b"\x3e\x00":
            raise ValueError(_ERROR)
        python = re.search(r"\.cpython-([0-9]+)[-.]", name)
        if python and python[1] != "313":
            raise ValueError(_ERROR)


def _files(directory: Path, prefix: str):
    for path in sorted(directory.iterdir()):
        if path.is_symlink():
            raise ValueError(_ERROR)
        name = path.name
        if name.lower().startswith(".env") or name.lower() in _FORBIDDEN:
            raise ValueError(_ERROR)
        if name in _SKIP or name.endswith((".pyc", ".pyo")) or name.startswith("test_"):
            continue
        if name.startswith(".") or "\\" in name or any(ord(char) < 32 for char in name):
            raise ValueError(_ERROR)
        archive_name = f"{prefix}/{name}" if prefix else name
        if path.is_dir():
            yield from _files(path, archive_name)
        elif path.is_file() and path.stat().st_nlink == 1:
            if path.suffix.lower() in {".key", ".p12", ".pfx"}:
                raise ValueError(_ERROR)
            yield path, archive_name
        else:
            raise ValueError(_ERROR)


def _configured_ca(root: Path) -> Path:
    sys.path.insert(0, str(root / "python_api"))
    try:
        from app.config import get_settings
        selected = get_settings().woonari_db_ca_file
    finally:
        sys.path.pop(0)
    if selected is None or not selected.is_absolute():
        raise ValueError(_ERROR)
    return selected


def build_package(
    *, root: Path = ROOT, dependencies: Path | None = None,
    ca_file: Path | None = None, output: Path | None = None
) -> dict:
    """Return archive metadata only; never include settings or source contents."""
    temporary = None
    try:
        root = _safe_path(root)
        dependencies = _safe_path(dependencies or root / ".local/woonari/build/lambda")
        app = _safe_path(root / "python_api/app")
        if not dependencies.is_relative_to(root / ".local/woonari/build") or not dependencies.is_dir() or not app.is_dir():
            raise ValueError
        if any(not (dependencies / name).is_dir() for name in _REQUIRED):
            raise ValueError
        if any((dependencies / name).exists() for name in ("pytest", "_pytest", "ruff", "coverage")):
            raise ValueError
        if not (app / "main.py").is_file() or not (app / "lambda_runtime.py").is_file():
            raise ValueError
        ca = _safe_path(ca_file if ca_file is not None else _configured_ca(root))
        if not ca.is_file() or ca.stat().st_nlink != 1:
            raise ValueError
        _certificate(ca.read_bytes())
        directory = _safe_path(root / ".local/woonari/deploy")
        for parent in (root / ".local", root / ".local/woonari", directory):
            parent.mkdir(mode=0o700, exist_ok=True)
            if not parent.is_dir() or parent.stat().st_uid != os.getuid():
                raise ValueError
            parent.chmod(0o700)
        output = _safe_path(output or directory / "api-lambda.zip")
        if output.parent != directory or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,100}\.zip", output.name):
            raise ValueError
        if output.exists() and (not output.is_file() or output.stat().st_nlink != 1 or output.stat().st_uid != os.getuid()):
            raise ValueError
        entries = [*_files(dependencies, ""), *_files(app, "app"), (ca, "certs/rds-ca.pem")]
        names = [name for _, name in entries]
        if len(set(names)) != len(names):
            raise ValueError
        total = sum(path.stat().st_size for path, _ in entries)
        if total > MAX_UNCOMPRESSED:
            raise ValueError
        fd, temporary = tempfile.mkstemp(prefix=".api-lambda-", suffix=".zip", dir=directory)
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "wb") as stream, zipfile.ZipFile(stream, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
            actual = 0
            for path, name in sorted(entries, key=lambda entry: entry[1]):
                # Recheck links and sizes after inventory; failure leaves prior ZIP intact.
                _safe_path(path)
                content = path.read_bytes()
                actual += len(content)
                if actual > MAX_UNCOMPRESSED or _PRIVATE_KEY.search(content):
                    raise ValueError
                _native(name, content)
                if path.suffix.lower() in {".pem", ".crt"}:
                    _certificate(content)
                if name.startswith("app/") and path.suffix in {".py", ".json"}:
                    # The publication scanner's reviewed public literals are
                    # keyed by repository path, not the ZIP destination path.
                    _, findings = redact(content, path.relative_to(root).as_posix())
                    if findings:
                        raise ValueError
                info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = (stat.S_IFREG | 0o644) << 16
                info.compress_type = zipfile.ZIP_DEFLATED
                archive.writestr(info, content)
        if actual != total:
            raise ValueError
        with Path(temporary).open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        size = Path(temporary).stat().st_size
        os.replace(temporary, output)
        temporary = None
        return {"path": str(output), "sha256": digest, "zip_bytes": size,
                "uncompressed_bytes": total, "files": len(entries)}
    except (OSError, ValueError, TypeError, RuntimeError, ImportError, zipfile.BadZipFile):
        raise RuntimeError(_ERROR) from None
    finally:
        if temporary is not None:
            Path(temporary).unlink(missing_ok=True)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Woonari production Lambda ZIP (metadata only)")
    parser.add_argument("--output", type=Path)
    arguments = parser.parse_args(argv)
    try:
        print(json.dumps(build_package(output=arguments.output), ensure_ascii=False))
    except RuntimeError:
        print(_ERROR, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
