"""Request limits and the MCP server, from the S11-12 backend audit (#697)."""

import io
import json
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import app.main as main_module
from app.importers.asc import import_asc
from app.importers.asc_reader import AscWire
from app.main import app
from app.mcp import protocol, tools
from app.models import SimulationRequest
from tests.test_mcp import call, fixture, refused, request, result_of

client = TestClient(app)


# --- HTTP ----------------------------------------------------------------------------------


def test_a_too_large_body_is_refused_by_its_length() -> None:
    body = b'{"x": "' + b"a" * main_module.MAX_REQUEST_BYTES + b'"}'
    response = client.post("/api/netlist", content=body,
                           headers={"content-type": "application/json"})  # fmt: skip
    assert response.status_code == 413


def test_a_too_large_chunked_body_is_refused_while_it_comes() -> None:
    def chunks():  # type: ignore[no-untyped-def]
        yield b'{"x": "'
        for _ in range(main_module.MAX_REQUEST_BYTES // 65536 + 1):
            yield b"a" * 65536
        yield b'"}'

    response = client.post("/api/netlist", content=chunks(),
                           headers={"content-type": "application/json"})  # fmt: skip
    assert response.status_code == 413


def test_a_normal_body_still_passes() -> None:
    body = {"schematic": fixture("divider_op", "schematic.json"),
            "analysis": fixture("divider_op", "analysis.json")}  # fmt: skip
    assert client.post("/api/netlist", json=body).status_code == 200


def test_a_simulation_waits_for_a_free_place_and_gives_up_when_stopped(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(main_module, "_simulations", threading.BoundedSemaphore(1))
    main_module._simulations.acquire()  # every place is taken
    body = SimulationRequest.model_validate(
        {
            "schematic": fixture("divider_op", "schematic.json"),
            "analysis": fixture("divider_op", "analysis.json"),
        }  # fmt: skip
    )
    cancel = threading.Event()
    threading.Timer(0.2, cancel.set).start()
    started = time.monotonic()
    result = main_module._simulate(body, cancel)
    assert time.monotonic() - started >= 0.2
    assert [(e.code, e.params) for e in result.errors] == [
        ("SIMULATION_FAILED", {"variant": "cancelled"})
    ]


def test_a_simulation_gives_its_place_back(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(main_module, "_simulations", threading.BoundedSemaphore(1))
    monkeypatch.setattr(main_module, "_simulate_now", lambda *_: "done")
    body = SimulationRequest.model_validate(
        {
            "schematic": fixture("divider_op", "schematic.json"),
            "analysis": fixture("divider_op", "analysis.json"),
        }  # fmt: skip
    )
    for _ in range(3):  # would wait forever if the place were kept
        assert main_module._simulate(body, threading.Event()) == "done"


# --- .asc import: diagonal wires -----------------------------------------------------------


def test_many_diagonal_wires_are_imported_quickly() -> None:
    lines = ["Version 4", "SHEET 1 880 680"]
    lines += [f"WIRE {i * 16} 0 {i * 16 + 16} 16" for i in range(3000)]
    started = time.monotonic()
    import_asc("\n".join(lines) + "\n")
    assert time.monotonic() - started < 5


@pytest.mark.parametrize(
    ("wire", "inside"),
    [
        (AscWire(0, 0, 64, 64), [(32, 32), (16, 16)]),
        (AscWire(0, 0, 96, 32), [(48, 16)]),  # gcd 32: only every 3rd x has whole y...
        (AscWire(64, 0, 0, 64), [(32, 32)]),
    ],
)
def test_points_on_a_diagonal_wire(wire: AscWire, inside: list[tuple[int, int]]) -> None:
    from app.importers.asc import _diagonal_points

    others = {(0, 0), (64, 64), (32, 48), (2, 1), (96, 32), (64, 0), (0, 64)}
    points = set(inside) | others
    assert sorted(_diagonal_points(points, wire)) == sorted(inside)
    many = points | {(1000 + i, 0) for i in range(200)}  # more points than places: same
    assert sorted(_diagonal_points(many, wire)) == sorted(inside)


# --- MCP -----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("method", "params"),
    [("tools/call", {"name": ["list_components"]}), ("resources/read", {"uri": {"a": 1}})],
)
def test_a_name_that_is_not_a_string_is_invalid(method: str, params: dict) -> None:
    assert request(method, params)["error"]["code"] == protocol.INVALID_PARAMS


def test_a_line_too_long_is_skipped_without_being_kept(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(protocol, "MAX_MESSAGE_BYTES", 64)
    stdin = io.BytesIO(
        b'{"jsonrpc": "2.0", "id": 1, "method": "ping", "params": {"x": "' + b"a" * 500 + b'"}}\n'
        b'{"jsonrpc": "2.0", "id": 2, "method": "ping"}\n'
    )
    stdout = io.BytesIO()
    tools.create_server().serve(stdin, stdout)
    answers = [json.loads(line) for line in stdout.getvalue().splitlines()]
    assert answers[0]["error"]["code"] == protocol.INVALID_REQUEST
    assert answers[1] == {"jsonrpc": "2.0", "id": 2, "result": {}}


def test_a_folder_is_not_a_file(tmp_path: Path) -> None:
    folder = tmp_path / "circuit.psice"
    folder.mkdir()
    assert "is not a file" in refused("build_netlist", path=str(folder),
                                      analysis={"kind": "op"})  # fmt: skip


@pytest.mark.parametrize(
    ("envelope", "said"),
    [
        ({"version": 99}, "version 99"),
        ({}, "version None"),
        ({"version": True}, "version True"),
    ],  # fmt: skip
)
def test_an_envelope_of_another_version_is_refused(
    tmp_path: Path, envelope: dict, said: str
) -> None:
    path = tmp_path / "circuit.psice"
    doc = fixture("divider_op", "schematic.json")
    path.write_text(json.dumps({"format": "psice-schematic", **envelope, "doc": doc}), "utf-8")
    assert said in refused("build_netlist", path=str(path), analysis={"kind": "op"})


def test_an_empty_signal_name_is_refused() -> None:
    message = refused("simulate", schematic=fixture("divider_op", "schematic.json"),
                      analysis={"kind": "op"}, signals=[""])  # fmt: skip
    assert "signals" in message


def test_an_ac_trace_without_values() -> None:
    trace = result_of("lowpass_ac").traces[0]
    trace.values, trace.imag = [], None
    assert tools.ac_summary(trace, [], 2)["samples"] == []  # used to raise ValueError


def test_an_upper_case_asc_file_keeps_its_title(tmp_path: Path) -> None:
    path = tmp_path / "FILTRE.ASC"
    path.write_text("Version 4\nSHEET 1 880 680\n", "utf-8")
    result = call("import_asc", path=str(path))
    assert result["isError"] is False
    assert result["structuredContent"]["file"]["doc"]["title"] == "FILTRE"


def test_a_null_ac_signal_has_no_maximum_and_no_cutoff() -> None:
    trace = result_of("lowpass_ac").traces[0]
    trace.values, trace.imag = [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]
    summary = tools.ac_summary(trace, [10.0, 100.0, 1000.0], 3)
    assert summary["frequency_at_max"] is None
    assert "cutoff_3db_after_max" not in summary


def test_the_mcp_simulation_has_a_short_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict = {}

    def engine(netlist, analysis, **options):  # type: ignore[no-untyped-def]
        seen.update(options)
        return result_of("divider_op")

    # Since .tf/.noise/.step reach the MCP server (app.main.simulate_request), the short
    # timeout is a timer that stops the engine like the Stop button: see test_mcp.py.
    monkeypatch.setattr(main_module, "run_simulation", engine)
    call("simulate", schematic=fixture("divider_op", "schematic.json"), analysis={"kind": "op"})
    assert seen["cancel_event"] is not None and not seen["cancel_event"].is_set()
    assert tools.SIMULATION_TIMEOUT_SECONDS == 60
