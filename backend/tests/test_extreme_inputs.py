"""Requests that used to stop the server or answer HTTP 500 (#765)."""

import io
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api.text import has_invalid_text
from app.main import app
from app.mcp.protocol import INVALID_REQUEST, PARSE_ERROR, encode, error
from app.mcp.tools import create_server

SERVER = create_server()
client = TestClient(app, raise_server_exceptions=False)
JSON = {"content-type": "application/json"}
LONE = "\\ud800"  # half of a pair, as written in JSON
PAIR = "\\ud83d\\ude00"  # a whole one: an emoji
DEEP = "[" * 100_000 + "]" * 100_000


def body(title: str, comp_id: str = "c1") -> str:
    return (
        '{"schematic": {"title": "' + title + '", "components": [{"id": "' + comp_id + '", '
        '"type": "x", "position": {"x": 0, "y": 0}}]}, "analysis": {"kind": "op"}}'
    )


def test_has_invalid_text() -> None:
    assert has_invalid_text(f'"{LONE}"'.encode())
    assert has_invalid_text(f'{{"{LONE}": 1}}'.encode())
    assert not has_invalid_text(f'"{PAIR}"'.encode())
    assert not has_invalid_text(f'"\\{LONE}"'.encode())  # the text '\ud800', not the character
    assert not has_invalid_text(f'"{LONE}'.encode())  # not JSON: said by the reader


@pytest.mark.parametrize("route", ["/api/netlist", "/api/simulate", "/api/simulate/stream"])
@pytest.mark.parametrize("content", [body(LONE), body("ok", LONE)])
def test_an_invalid_character_is_a_422(route: str, content: str) -> None:
    response = client.post(route, content=content, headers=JSON)
    assert response.status_code == 422
    assert "Unicode" in response.json()["detail"]


def test_an_emoji_is_fine() -> None:
    assert client.post("/api/netlist", content=body(PAIR), headers=JSON).status_code == 200


def test_an_invalid_character_in_the_other_routes() -> None:
    for route in ("/api/import/asc", "/api/models"):
        content = '{"text": "' + LONE + '", "file_name": "a.json"}'
        assert client.post(route, content=content, headers=JSON).status_code == 422


def test_a_model_file_nested_too_deep(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PSICE_MODELS_DIR", str(tmp_path))
    response = client.post("/api/models", json={"text": DEEP, "file_name": "deep.json"})
    assert response.status_code == 200
    assert [e["code"] for e in response.json()["errors"]] == ["MODEL_FILE_INVALID"]


@pytest.mark.parametrize("line", [DEEP, "1" * 5000])
def test_mcp_survives_an_unreadable_line(line: str) -> None:
    answer = SERVER.handle_line(line.encode())
    assert answer is not None and answer["error"]["code"] == PARSE_ERROR


def test_mcp_survives_an_invalid_character() -> None:
    lines = [
        '{"jsonrpc": "2.0", "id": 7, "method": "' + LONE + '"}',
        '{"jsonrpc": "2.0", "id": "' + LONE + '", "method": "ping"}',
        '{"jsonrpc": "2.0", "id": 8, "method": "ping"}',
    ]
    out = io.BytesIO()
    SERVER.serve(io.BytesIO("\n".join(lines).encode()), out)
    answers = [json.loads(line) for line in out.getvalue().splitlines()]
    assert [a["id"] for a in answers] == [7, None, 8]
    assert answers[0]["error"]["code"] == INVALID_REQUEST
    assert answers[2]["result"] == {}


def test_mcp_always_writes_its_answer() -> None:
    assert json.loads(encode(error(1, INVALID_REQUEST, "\ud800")))["error"]["message"] == "?"


@pytest.mark.parametrize(
    ("content", "message"), [(DEEP, "not valid JSON"), ('{"title": "\\ud800"}', "Unicode")]
)
def test_mcp_files(tmp_path: Path, content: str, message: str) -> None:
    file = tmp_path / "a.psice"
    file.write_text(content, encoding="utf-8")
    arguments = {"path": str(file), "analysis": {"kind": "op"}}
    call = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": "build_netlist", "arguments": arguments}}  # fmt: skip
    answer = SERVER.handle_line(json.dumps(call).encode())
    assert answer is not None and answer["result"]["isError"]
    assert message in answer["result"]["content"][0]["text"]
