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
from app.netlist.library import get_library

SERVER = create_server()
client = TestClient(app, raise_server_exceptions=False)
JSON = {"content-type": "application/json"}
LONE = "\\ud800"  # half of a pair, as written in JSON
RAW = "\ud800"  # the same one, not escaped: sent as the bytes ED A0 80
PAIR = "\\ud83d\\ude00"  # a whole one: an emoji
DEEP = "[" * 100_000 + "]" * 100_000


def body(title: str, comp_id: str = "c1") -> str:
    return (
        '{"schematic": {"title": "' + title + '", "components": [{"id": "' + comp_id + '", '
        '"type": "x", "position": {"x": 0, "y": 0}}]}, "analysis": {"kind": "op"}}'
    )


def raw_bytes(text: str, encoding: str = "utf-8") -> bytes:
    """`text` encoded with its lone halves, as only a broken client does."""
    return text.encode(encoding, "surrogatepass")


def test_has_invalid_text() -> None:
    assert has_invalid_text(f'"{LONE}"'.encode())
    assert has_invalid_text(f'{{"{LONE}": 1}}'.encode())
    assert not has_invalid_text(f'"{PAIR}"'.encode())
    assert not has_invalid_text(f'"\\{LONE}"'.encode())  # the text '\ud800', not the character
    assert not has_invalid_text(f'"{LONE}'.encode())  # not JSON: said by the reader


def test_has_invalid_text_not_escaped() -> None:
    assert has_invalid_text(raw_bytes(f'"{RAW}"'))
    assert not has_invalid_text('"\ud7ff 한 😀"'.encode())  # ED 9F BF: the last one before them
    # json.loads() also reads UTF-16.
    assert has_invalid_text(raw_bytes(f'"{RAW}"', "utf-16"))
    assert has_invalid_text(f'"{LONE}"'.encode("utf-16"))
    assert not has_invalid_text('"é 😀"'.encode("utf-16"))


@pytest.mark.parametrize("route", ["/api/netlist", "/api/simulate", "/api/simulate/stream"])
@pytest.mark.parametrize(
    "content",
    [
        body(LONE).encode(),
        body("ok", LONE).encode(),
        raw_bytes(body(RAW)),
        raw_bytes(body("ok", RAW)),
        raw_bytes(body("ok", RAW), "utf-16"),
    ],
)
def test_an_invalid_character_is_a_422(route: str, content: bytes) -> None:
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


def test_a_model_file_with_an_invalid_character(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    # Put in the folder by hand (POST /api/models refuses it before): left out, the others stay.
    for value, label in (("D_GOOD", "Diode"), ("D_BAD", RAW)):
        model = {"value": value, "label": label, "text": f".model {value} D(Is=1n)"}
        content = json.dumps({"type": "diode", "models": [model]})
        (tmp_path / f"{value}.json").write_text(content, encoding="utf-8")
    monkeypatch.setenv("PSICE_MODELS_DIR", str(tmp_path))
    get_library.cache_clear()
    try:
        response = client.get("/api/library")
    finally:
        get_library.cache_clear()
    assert response.status_code == 200
    assert "D_GOOD" in response.text and "D_BAD" not in response.text
    assert "D_BAD.json" in caplog.text


@pytest.mark.parametrize("line", [DEEP, "1" * 5000])
def test_mcp_survives_an_unreadable_line(line: str) -> None:
    answer = SERVER.handle_line(line.encode())
    assert answer is not None and answer["error"]["code"] == PARSE_ERROR


def test_mcp_survives_an_invalid_character() -> None:
    lines = [
        '{"jsonrpc": "2.0", "id": 7, "method": "' + LONE + '"}',
        '{"jsonrpc": "2.0", "id": "' + LONE + '", "method": "ping"}',
        '{"jsonrpc": "2.0", "id": 8, "method": "ping"}',
        '{"jsonrpc": "2.0", "id": "abc", "method": "' + LONE + '"}',
        '{"jsonrpc": "2.0", "id": true, "method": "' + LONE + '"}',
    ]
    out = io.BytesIO()
    SERVER.serve(io.BytesIO("\n".join(lines).encode()), out)
    answers = [json.loads(line) for line in out.getvalue().splitlines()]
    # The client finds its request with the id, unless it cannot be written or is not one.
    assert [a["id"] for a in answers] == [7, None, 8, "abc", None]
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
