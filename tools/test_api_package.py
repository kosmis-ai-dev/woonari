"""CR-028 / T-048: inspect actual ZIP contents and reject unsafe package inputs."""

import hashlib
import stat
import zipfile
from pathlib import Path

import api_package as package
import certifi
import pytest


@pytest.fixture
def project(tmp_path):
    app = tmp_path / "python_api/app"
    app.mkdir(parents=True)
    for name in ("__init__.py", "main.py", "lambda_runtime.py"):
        (app / name).write_text("# production application\n")
    (app / "data").mkdir()
    (app / "data/rules.json").write_text('{"rule": "운세"}', encoding="utf-8")
    dependencies = tmp_path / ".local/woonari/build/lambda"
    dependencies.mkdir(parents=True)
    for name in package._REQUIRED:
        (dependencies / name).mkdir()
        (dependencies / name / "__init__.py").write_text("# pinned dependency\n")
    ca = tmp_path / "public-ca.pem"
    ca.write_bytes(Path(certifi.where()).read_bytes())
    return {"root": tmp_path, "dependencies": dependencies, "ca_file": ca}


def test_zip_contains_only_runtime_app_dependencies_public_ca_and_private_metadata(project):
    root = project["root"]
    (root / "python_api/.env").write_text("DO_NOT_PACKAGE=private-value\n")
    (root / "python_api/app/__pycache__").mkdir()
    (root / "python_api/app/__pycache__/main.pyc").write_bytes(b"cache")
    (root / "python_api/app/tests").mkdir()
    (root / "python_api/app/tests/test_private.py").write_text("private-value")
    (project["dependencies"] / "bin").mkdir()
    (project["dependencies"] / "bin/server").write_text("local-build-interpreter")
    metadata = package.build_package(**project)
    output = Path(metadata["path"])
    assert output == root / ".local/woonari/deploy/api-lambda.zip"
    assert stat.S_IMODE(output.stat().st_mode) == 0o600
    assert stat.S_IMODE(output.parent.stat().st_mode) == 0o700
    assert metadata["sha256"] == hashlib.sha256(output.read_bytes()).hexdigest()
    assert metadata["zip_bytes"] == output.stat().st_size
    assert set(metadata) == {"path", "sha256", "zip_bytes", "uncompressed_bytes", "files"}
    with zipfile.ZipFile(output) as archive:
        assert archive.testzip() is None
        names = archive.namelist()
        assert "app/main.py" in names and "app/lambda_runtime.py" in names
        assert "app/data/rules.json" in names and "mangum/__init__.py" in names
        assert archive.read("certs/rds-ca.pem") == project["ca_file"].read_bytes()
        assert not any(".env" in name or "tests/" in name or "__pycache__" in name or "bin/" in name for name in names)
        assert metadata["uncompressed_bytes"] == sum(info.file_size for info in archive.infolist())
        assert metadata["files"] == len(names)
        assert all(stat.S_IMODE(info.external_attr >> 16) == 0o644 for info in archive.infolist())
    assert package.build_package(**project)["sha256"] == metadata["sha256"]


@pytest.mark.parametrize("name", [".env", ".env.production", "credentials.json", "secrets.json", "id_rsa", "private.key", "tls.p12", "tls.pfx", ".hidden", "bad\\name.py"])
def test_secrets_or_hidden_names_are_rejected_without_content_in_errors(project, name):
    (project["root"] / "python_api/app" / name).write_text("private-value")
    with pytest.raises(RuntimeError) as error:
        package.build_package(**project)
    assert str(error.value) == package._ERROR
    assert "private-value" not in str(error.value)
    assert not (project["root"] / ".local/woonari/deploy/api-lambda.zip").exists()


@pytest.mark.parametrize("location", ["app-file", "app-dir", "deps-root", "ca", "output"])
def test_symlinks_cannot_read_or_overwrite_outside_package_inputs(project, location):
    root, dependencies, ca = project["root"], project["dependencies"], project["ca_file"]
    if location == "app-file":
        (root / "python_api/app/linked.py").symlink_to(ca)
    elif location == "app-dir":
        (root / "python_api/app/linked").symlink_to(dependencies, target_is_directory=True)
    elif location == "deps-root":
        project["dependencies"] = dependencies.parent / "linked"
        project["dependencies"].symlink_to(dependencies, target_is_directory=True)
    elif location == "ca":
        project["ca_file"] = root / "linked-ca.pem"
        project["ca_file"].symlink_to(ca)
    else:
        output = root / ".local/woonari/deploy/api-lambda.zip"
        output.parent.mkdir()
        output.symlink_to(ca)
    with pytest.raises(RuntimeError):
        package.build_package(**project)
    assert ca.read_bytes() == Path(certifi.where()).read_bytes()


@pytest.mark.parametrize("kind", ["PRIVATE KEY", "RSA PRIVATE KEY", "OPENSSH PRIVATE KEY"])
def test_private_keys_are_rejected_even_with_an_innocent_filename(project, kind):
    content = ("-----" + f"BEGIN {kind}-----\nPRIVATE-VALUE\n-----" + f"END {kind}-----\n").encode()
    (project["dependencies"] / "innocent.txt").write_bytes(content)
    with pytest.raises(RuntimeError):
        package.build_package(**project)


def test_embedded_source_credentials_are_rejected(project):
    key = "DB_" + "PASSWORD"
    (project["root"] / "python_api/app/main.py").write_text(f'{key} = "private-value"\n')
    with pytest.raises(RuntimeError):
        package.build_package(**project)


def test_public_oauth_literal_uses_the_existing_repository_scanner_review(project):
    key = "to" + "ken"
    (project["root"] / "python_api/app/auth_providers.py").write_text(
        f'{key} = "https://kauth.kakao.com/oauth/token"\n'
    )
    assert package.build_package(**project)["files"] > 0


def test_invalid_public_ca_and_missing_lambda_handler_are_rejected(project):
    project["ca_file"].write_text("not a certificate")
    with pytest.raises(RuntimeError):
        package.build_package(**project)
    project["ca_file"].write_bytes(Path(certifi.where()).read_bytes())
    (project["root"] / "python_api/app/lambda_runtime.py").unlink()
    with pytest.raises(RuntimeError):
        package.build_package(**project)


@pytest.mark.parametrize("filename,header", [
    ("native.cpython-311-x86_64-linux-gnu.so", b"\x7fELF\x02\x01" + bytes(12) + b"\x3e\x00"),
    ("native.so", b"\xcf\xfa\xed\xfe"),
    ("native.so", b"\x7fELF\x02\x01" + bytes(12) + b"\xb7\x00"),
    ("native.dylib", b"Mac native library"),
    ("native.pyd", b"Windows native library")
])
def test_non_linux_x86_64_or_wrong_python_native_code_is_rejected(project, filename, header):
    (project["dependencies"] / filename).write_bytes(header)
    with pytest.raises(RuntimeError):
        package.build_package(**project)


def test_correct_linux_python313_binary_is_preserved(project):
    content = b"\x7fELF\x02\x01" + bytes(12) + b"\x3e\x00" + bytes(44)
    name = "native.cpython-313-x86_64-linux-gnu.so"
    (project["dependencies"] / name).write_bytes(content)
    metadata = package.build_package(**project)
    with zipfile.ZipFile(metadata["path"]) as archive:
        assert archive.read(name) == content


def test_limit_failure_preserves_prior_zip_and_removes_temporary_output(project, monkeypatch):
    metadata = package.build_package(**project)
    output = Path(metadata["path"])
    previous = output.read_bytes()
    monkeypatch.setattr(package, "MAX_UNCOMPRESSED", 1)
    with pytest.raises(RuntimeError):
        package.build_package(**project)
    assert output.read_bytes() == previous
    assert not list(output.parent.glob(".api-lambda-*"))


@pytest.mark.parametrize("case", ["collision", "missing-dependency", "dev-dependency", "outside-output", "traversal-dependencies"])
def test_incomplete_or_mixed_dependency_bundle_is_rejected(project, case):
    dependencies = project["dependencies"]
    if case == "collision":
        (dependencies / "app").mkdir()
        (dependencies / "app/main.py").write_text("dependency collision")
    elif case == "missing-dependency":
        (dependencies / "mangum/__init__.py").unlink()
        (dependencies / "mangum").rmdir()
    elif case == "dev-dependency":
        (dependencies / "_pytest").mkdir()
    elif case == "outside-output":
        project["output"] = project["root"] / "public.zip"
    else:
        project["dependencies"] = dependencies / "../../../../python_api/app"
    with pytest.raises(RuntimeError):
        package.build_package(**project)
