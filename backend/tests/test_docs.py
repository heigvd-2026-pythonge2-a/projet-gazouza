"""The user documentation follows the backend (AGENTS.md: same PR as the change).

A new error code or component that nobody documented makes these tests fail, instead of a
student meeting a message that the site does not explain.
"""

import re
import typing
from pathlib import Path

import pytest

from app.main import app
from app.models import DiagnosticCode
from app.netlist.library import ComponentType, get_library

ROOT = Path(__file__).resolve().parents[2]
GUIDE = ROOT / "website" / "src" / "content" / "docs" / "guide"
CODES = typing.get_args(DiagnosticCode)


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


@pytest.mark.parametrize("code", CODES)
def test_every_code_is_explained_on_the_site(code: str) -> None:
    assert f"`{code}`" in read(GUIDE / "erreurs.md")


@pytest.mark.parametrize("code", CODES)
def test_every_code_is_in_the_format_spec(code: str) -> None:
    assert code in read(ROOT / "docs" / "format-schema.md")


def test_the_site_names_no_unknown_code() -> None:
    # A code renamed or removed in the contract must not stay on the site.
    written = set(re.findall(r"`([A-Z][A-Z0-9_]{3,})`", read(GUIDE / "erreurs.md")))
    assert written - set(CODES) == set()


@pytest.mark.parametrize("component", get_library().values(), ids=lambda c: c.type)
def test_every_component_is_in_the_components_guide(component: ComponentType) -> None:
    assert component.label in read(GUIDE / "composants.md")


@pytest.mark.parametrize("path", app.openapi()["paths"])
def test_every_route_is_in_the_api_page(path: str) -> None:
    assert f"`{path}`" in read(
        ROOT / "website" / "src" / "content" / "docs" / "developpeurs" / "api.md"
    )
