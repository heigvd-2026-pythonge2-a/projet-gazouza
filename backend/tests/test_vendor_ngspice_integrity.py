"""Integrity checks for vendored ngspice Windows binaries (issue #763)."""

import hashlib
from pathlib import Path

VENDOR_DIR = Path(__file__).resolve().parent.parent / "vendor" / "ngspice"

EXPECTED_SHA256: dict[str, str] = {
    "COPYING": "6d939001e899ede403277fb37124c2af6f1cf92926465cd8f4bf59859e06f579",
    "bin/libomp140.x86_64.dll": "644c49149f8a5d9275a83e9331a0adbd14620f930190e985d30b842107123597",
    "bin/ngspice_con.exe": "22d5cae2bd32b2e39157a8d27bf457122f68285b72a9ebefdf41551b628233ab",
    "bin/samplerate.dll": "2e24802f94b584173de7358a5f26d3147226f417dcebeb69bee98994022483ce",
    "bin/sndfile.dll": "4e3bd2de8e1485110eaebef8e1239471f73d608773831c323bf528e05645655e",
    "lib/ngspice/analog.cm": "ba754b0470e0962a9e14c3453cbe038e08d77937e87f8f80428ee6f2ff021a78",
    "lib/ngspice/digital.cm": "fb205d4c848f6616595f24cd0b8f2d9b6130694aac00798f51d6f597136d5549",
    "lib/ngspice/spice2poly.cm": "20c19a82c60921915f5423693def1c818d5973cd833234715c74007c5f25bb50",
    "lib/ngspice/table.cm": "ad6e5b6a30453d9e83692259e2f5898ae8f4cf9c35fba9209be705b6cf0ad77b",
    "lib/ngspice/tlines.cm": "c6acb748d815d1ebe16afd412440caaafba14f6d68bdf9a67d82b4d1255a2290",
    "lib/ngspice/xtradev.cm": "0c7cf30504d1bc8a3ff05ce5760fe4455d58de5d6eb1d5dd9c270f310c415087",
    "lib/ngspice/xtraevt.cm": "008da27af00bf5ea370ab145bedde5b4186504aca52dc51165088bfea509fe34",
    "share/ngspice/scripts/spinit": (
        "664ca6506ba4dd2d2814a629eba1dd7668ea5b75216d07b776a0817b1bbac8bd"
    ),
}


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def test_vendor_ngspice_files_match_pinned_sha256() -> None:
    for rel_path, expected in EXPECTED_SHA256.items():
        full_path = VENDOR_DIR / rel_path
        assert full_path.is_file(), f"Missing vendored ngspice file: {rel_path}"
        actual = _sha256(full_path)
        assert actual == expected, f"SHA-256 mismatch for {rel_path}: {actual} != {expected}"


def test_vendor_ngspice_has_no_unexpected_binaries() -> None:
    binary_suffixes = {".exe", ".dll", ".cm"}
    found = {
        path.relative_to(VENDOR_DIR).as_posix()
        for path in VENDOR_DIR.rglob("*")
        if path.is_file() and path.suffix.lower() in binary_suffixes
    }
    expected_binaries = {
        rel for rel in EXPECTED_SHA256 if Path(rel).suffix.lower() in binary_suffixes
    }
    assert found == expected_binaries
