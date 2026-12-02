"""POST /api/models (#472): install a model file from the editor, without restarting."""

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.models import ModelFileResult
from app.netlist import library as library_module
from app.netlist.library import get_library, safe_file_name
from tests.test_model_files import NPN_TEXT, OPAMP_TEXT, model, model_file, options, write

client = TestClient(app)


@pytest.fixture
def user_dir(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    directory = tmp_path / "models"  # not created yet: the route creates it
    monkeypatch.setenv("PSICE_MODELS_DIR", str(directory))
    get_library.cache_clear()
    yield directory
    get_library.cache_clear()


def post(data: object, file_name: str = "mine.json") -> ModelFileResult:
    text = data if isinstance(data, str) else json.dumps(data)
    response = client.post("/api/models", json={"text": text, "file_name": file_name})
    assert response.status_code == 200
    return ModelFileResult.model_validate(response.json())


def palette_options(component_type: str) -> list[str]:
    entry = next(c for c in client.get("/api/library").json() if c["type"] == component_type)
    choice = next(p for p in entry["params"] if p["name"] == "model")
    return [o["value"] for o in choice["options"]]


def refusal(result: ModelFileResult) -> str:
    assert result.type is None and result.models == []
    assert [e.code for e in result.errors] == ["MODEL_FILE_INVALID"]
    assert result.errors[0].message.startswith("Ce fichier de modèles est refusé")
    return result.errors[0].message


def test_installs_and_reloads_the_library(user_dir: Path) -> None:
    assert "Q_TEST" not in palette_options("npn")  # the library is read (cached) first
    data = model_file(
        "npn", model("Q_TEST", NPN_TEXT), model("Q_TEST2", ".model Q_TEST2 NPN(Bf=200)")
    )
    result = post(data, "bc547.json")
    assert result == ModelFileResult(type="npn", models=["Q_TEST", "Q_TEST2"])
    assert json.loads((user_dir / "bc547.json").read_text("utf-8")) == data
    assert palette_options("npn")[-2:] == ["Q_TEST", "Q_TEST2"]  # without restarting


def test_a_file_with_the_same_name_is_replaced(user_dir: Path) -> None:
    write(user_dir, "Mine.json", model_file("npn", model("Q_TEST", NPN_TEXT)))
    # Same model name: refused against another file, accepted when it replaces its own file.
    assert "already used" in refusal(post(model_file("npn", model("Q_TEST", NPN_TEXT)), "b.json"))
    result = post(model_file("opamp_real", model("OA_TEST", OPAMP_TEXT)), "mine.json")
    assert result.errors == [] and result.models == ["OA_TEST"]
    assert [p.name for p in user_dir.iterdir()] == ["Mine.json"]  # same file, on any OS
    assert "Q_TEST" not in options(get_library(), "npn")
    assert "OA_TEST" in options(get_library(), "opamp_real")


@pytest.mark.parametrize(
    ("data", "reason"),
    [
        ("{", "Expecting"),
        ({"type": "npn"}, "models"),
        (model_file("relay", model("Q_X", NPN_TEXT)), "unknown component type"),
        (model_file("npn", model("Q_NPN_GP", NPN_TEXT)), "already used"),
        (model_file("pnp", model("Q_X", ".model Q_X NPN(Bf=100)")), "cannot replace"),
        (model_file("npn", model("Q_X", "B1 a b V=1")), "mine.json"),
    ],
)
def test_a_refused_file_is_not_written(user_dir: Path, data: object, reason: str) -> None:
    assert reason in refusal(post(data))
    assert not user_dir.exists()


def test_too_large(user_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(library_module, "MAX_MODEL_FILE_BYTES", 10)
    assert "larger than" in refusal(post(model_file("npn", model("Q_TEST", NPN_TEXT))))


def test_no_user_folder(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PSICE_MODELS_DIR", "")
    assert "no user model folder" in refusal(post(model_file("npn", model("Q_TEST", NPN_TEXT))))


def test_cannot_write(user_dir: Path) -> None:
    user_dir.parent.mkdir(exist_ok=True)
    user_dir.write_text("a file, not a folder", encoding="utf-8")
    assert "cannot write" in refusal(post(model_file("npn", model("Q_TEST", NPN_TEXT))))


@pytest.mark.parametrize(
    ("file_name", "expected"),
    [
        ("njm4565.json", "njm4565.json"),
        ("NJM 4565.JSON", "NJM_4565.json"),
        (r"..\..\Windows\evil.json", "evil.json"),
        ("../../etc/passwd", "passwd.json"),
        ("..", "modeles.json"),
        ("", "modeles.json"),
        ("é" * 3 + ".json", "modeles.json"),
        ("a" * 200, "a" * 80 + ".json"),
        ("CON.json", "_CON.json"),
        ("nul", "_nul.json"),
        ("com1.models.json", "_com1.models.json"),
        ("console.json", "console.json"),
    ],
)
def test_safe_file_name(file_name: str, expected: str) -> None:
    assert safe_file_name(file_name) == expected
