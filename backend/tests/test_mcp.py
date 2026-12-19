"""MCP server (#430): the protocol over stdio, the tools and the resources."""

import io
import json
import math
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import main as main_module
from app.main import app
from app.mcp import protocol, tools
from app.mcp.__main__ import main
from app.mcp.protocol import Server, Tool, ToolError
from app.mcp.tools import create_server, indices, summarize
from app.models import Diagnostic, SimulationResult
from tests.test_opamps import has_ngspice

# What the engine answers when it is stopped (app/engines/runner.py).
CANCELLED = Diagnostic(
    code="SIMULATION_FAILED", message="Simulation arrêtée.", params={"variant": "cancelled"}
)

BACKEND_DIR = Path(__file__).resolve().parents[1]
FIXTURES = BACKEND_DIR.parent / "shared" / "fixtures"
SERVER = create_server()


def fixture(name: str, file: str) -> Any:
    return json.loads((FIXTURES / name / file).read_text("utf-8"))


def request(method: str, params: dict | None = None, request_id: int = 1) -> dict:
    message: dict[str, Any] = {"jsonrpc": "2.0", "id": request_id, "method": method}
    if params is not None:
        message["params"] = params
    answer = SERVER.handle(message)
    assert answer is not None and answer["id"] == request_id
    return answer


def call(name: str, **arguments: Any) -> dict:
    """The result of a tool, as the AI reads it (content and structured content agree)."""
    result = request("tools/call", {"name": name, "arguments": arguments})["result"]
    if not result["isError"]:
        assert json.loads(result["content"][0]["text"]) == result["structuredContent"]
    return result


def ok(name: str, **arguments: Any) -> dict:
    result = call(name, **arguments)
    assert result["isError"] is False, result["content"][0]["text"]
    return result["structuredContent"]


def refused(name: str, **arguments: Any) -> str:
    result = call(name, **arguments)
    assert result["isError"] is True
    return result["content"][0]["text"]


# --- Protocol ----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("asked", "answered"),
    [("2025-06-18", "2025-06-18"), ("2024-11-05", "2024-11-05"), ("1999-01-01", "2025-06-18")],
)
def test_initialize(asked: str, answered: str) -> None:
    result = request("initialize", {"protocolVersion": asked, "capabilities": {}})["result"]
    assert result["protocolVersion"] == answered
    assert result["serverInfo"]["name"] == "psice"
    assert set(result["capabilities"]) == {"tools", "resources"}
    assert "list_components" in result["instructions"]


def test_ping() -> None:
    assert request("ping")["result"] == {}


def test_tools_are_listed() -> None:
    listed = request("tools/list")["result"]["tools"]
    assert [t["name"] for t in listed] == [
        "list_components",
        "build_netlist",
        "simulate",
        "import_asc",
    ]
    for tool in listed:
        assert tool["inputSchema"]["type"] == "object"
        assert tool["annotations"] == {"readOnlyHint": True, "openWorldHint": False}


def test_a_notification_gets_no_answer() -> None:
    assert SERVER.handle({"jsonrpc": "2.0", "method": "notifications/initialized"}) is None
    assert SERVER.handle_line(b"   \n") is None


@pytest.mark.parametrize(
    ("line", "code"),
    [
        (b"{not json\n", protocol.PARSE_ERROR),
        (b"\xff\xfe\n", protocol.PARSE_ERROR),
        (b"[]\n", protocol.INVALID_REQUEST),
        (b'{"id": 1, "method": "ping"}\n', protocol.INVALID_REQUEST),
        (b'{"jsonrpc": "2.0", "id": 1}\n', protocol.INVALID_REQUEST),
        (
            b'{"jsonrpc": "2.0", "id": 1, "method": "ping", "params": [1]}\n',
            protocol.INVALID_PARAMS,
        ),
        (b'{"jsonrpc": "2.0", "id": 1, "method": "prompts/list"}\n', protocol.METHOD_NOT_FOUND),
        (
            b'{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "rm"}}\n',
            protocol.INVALID_PARAMS,
        ),
        (
            b'{"jsonrpc": "2.0", "id": 1, "method": "tools/call", '
            b'"params": {"name": "simulate", "arguments": [1]}}\n',
            protocol.INVALID_PARAMS,
        ),
        (
            b'{"jsonrpc": "2.0", "id": 1, "method": "resources/read", "params": {"uri": "x"}}\n',
            protocol.RESOURCE_NOT_FOUND,
        ),
    ],
)
def test_protocol_errors(line: bytes, code: int) -> None:
    answer = SERVER.handle_line(line)
    assert answer is not None and answer["error"]["code"] == code


def test_too_large_message(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(protocol, "MAX_MESSAGE_BYTES", 10)
    answer = SERVER.handle_line(b'{"jsonrpc": "2.0", "id": 1, "method": "ping"}\n')
    assert answer is not None and answer["error"]["code"] == protocol.INVALID_REQUEST


def test_a_crashing_tool_does_not_stop_the_server() -> None:
    def crash(_: dict) -> dict:
        raise RuntimeError("boom")

    server = Server(name="t", version="0", instructions="")
    server.add_tool(Tool("crash", "Crash", "", {"type": "object"}, crash))
    answer = server.handle({"jsonrpc": "2.0", "id": 7, "method": "tools/call",
                            "params": {"name": "crash"}})  # fmt: skip
    assert answer is not None and answer["error"]["code"] == protocol.INTERNAL_ERROR
    assert "boom" not in answer["error"]["message"]  # details stay in the log


def test_serve_keeps_stdout_for_the_protocol(capsys: pytest.CaptureFixture[str]) -> None:
    def noisy(_: dict) -> dict:
        print("a library writing on stdout")
        return {"done": True}

    server = Server(name="t", version="0", instructions="")
    server.add_tool(Tool("noisy", "Noisy", "", {"type": "object"}, noisy))
    stdin = io.BytesIO(
        b'{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "noisy"}}\n'
        b'{"jsonrpc": "2.0", "method": "notifications/initialized"}\n'
        b'{"jsonrpc": "2.0", "id": 2, "method": "ping"}\n'
    )
    stdout = io.BytesIO()
    server.serve(stdin, stdout)
    lines = stdout.getvalue().splitlines()
    assert [json.loads(line)["id"] for line in lines] == [1, 2]
    assert json.loads(lines[0])["result"]["structuredContent"] == {"done": True}
    assert "a library writing on stdout" in capsys.readouterr().err


def test_answers_are_utf8() -> None:
    stdin = io.BytesIO(b'{"jsonrpc": "2.0", "id": 1, "method": "resources/list"}\n')
    stdout = io.BytesIO()
    SERVER.serve(stdin, stdout)
    assert "Format des schémas Psice" in stdout.getvalue().decode("utf-8")


def test_main(monkeypatch: pytest.MonkeyPatch) -> None:
    class Stream:
        def __init__(self, data: bytes) -> None:
            self.buffer = io.BytesIO(data)

    stdin, stdout = Stream(b'{"jsonrpc": "2.0", "id": 1, "method": "ping"}\n'), Stream(b"")
    monkeypatch.setattr(sys, "stdin", stdin)
    monkeypatch.setattr(sys, "stdout", stdout)
    main()
    assert json.loads(stdout.buffer.getvalue()) == {"jsonrpc": "2.0", "id": 1, "result": {}}


def test_the_module_runs_as_a_program() -> None:
    # What an AI client does: start `python -m app.mcp` and talk to it on stdin / stdout.
    messages = [
        {"jsonrpc": "2.0", "id": 1, "method": "initialize",
         "params": {"protocolVersion": "2025-06-18"}},
        {"jsonrpc": "2.0", "method": "notifications/initialized"},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/call",
         "params": {"name": "build_netlist", "arguments": {
             "path": str(FIXTURES / "divider_op" / "schematic.json"), "analysis": {"kind": "op"}}}},
    ]  # fmt: skip
    process = subprocess.run(
        [sys.executable, "-m", "app.mcp"],
        input="".join(json.dumps(m) + "\n" for m in messages).encode("utf-8"),
        capture_output=True,
        cwd=BACKEND_DIR,
        timeout=60,
        check=True,
    )
    answers = [json.loads(line) for line in process.stdout.splitlines()]
    assert [a["id"] for a in answers] == [1, 2]
    assert answers[1]["result"]["structuredContent"]["ok"] is True


# --- Resources ---------------------------------------------------------------------------------


def test_resources() -> None:
    listed = request("resources/list")["result"]["resources"]
    uris = [r["uri"] for r in listed]
    assert uris[0] == "psice://docs/format-schema"
    assert "psice://fixtures/rc_tran" in uris
    spec = request("resources/read", {"uri": "psice://docs/format-schema"})["result"]
    assert "## 5. Bibliothèque" in spec["contents"][0]["text"]
    example = request("resources/read", {"uri": "psice://fixtures/rc_tran"})["result"]
    content = json.loads(example["contents"][0]["text"])
    assert content["file"]["format"] == "psice-schematic"
    assert content["analysis"] == fixture("rc_tran", "analysis.json")


def test_no_resources_outside_the_repository(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(tools, "FORMAT_SPEC", tmp_path / "missing.md")
    monkeypatch.setattr(tools, "FIXTURES_DIR", tmp_path / "missing")
    assert tools.resources() == []


# --- list_components / build_netlist -----------------------------------------------------------


def test_list_components() -> None:
    components = {c["type"]: c for c in ok("list_components")["components"]}
    assert components["resistor"]["pins"] == [
        {"name": "1", "x": 0, "y": -2},
        {"name": "2", "x": 0, "y": 2},
    ]
    assert components["opamp_real"]["prefix"] == "X"


def test_list_components_is_get_api_library() -> None:
    assert ok("list_components")["components"] == TestClient(app).get("/api/library").json()


def test_build_netlist_from_a_schematic() -> None:
    result = ok(
        "build_netlist", schematic=fixture("divider_op", "schematic.json"), analysis={"kind": "op"}
    )
    assert result["ok"] is True
    assert result["netlist"] == fixture("divider_op", "netlist.json")["netlist"]
    assert result["errors"] == []


@pytest.mark.parametrize("name", ["divider.psice", "OLD.PSICE.JSON", "divider.json"])
def test_build_netlist_from_an_editor_file(tmp_path: Path, name: str) -> None:
    # .psice since #478; files saved before as .psice.json still open.
    path = tmp_path / name
    envelope = {
        "format": "psice-schematic",
        "version": 1,
        "doc": fixture("divider_op", "schematic.json"),
    }
    path.write_text(json.dumps(envelope), encoding="utf-8")
    assert ok("build_netlist", path=str(path), analysis={"kind": "op"})["ok"] is True
    # The same envelope given inline.
    assert ok("build_netlist", schematic=envelope, analysis={"kind": "op"})["ok"] is True


def test_build_netlist_reports_the_mistakes() -> None:
    schematic = fixture("divider_op", "schematic.json")
    schematic["components"] = [c for c in schematic["components"] if c["type"] != "ground"]
    result = ok("build_netlist", schematic=schematic, analysis={"kind": "op"})
    assert result["ok"] is False and result["netlist"] == ""
    assert "NO_GROUND" in [e["code"] for e in result["errors"]]
    assert all(e["message"] for e in result["errors"])  # French message for the student


@pytest.mark.parametrize(
    ("arguments", "message"),
    [
        ({"analysis": {"kind": "op"}}, "Give either `schematic`"),
        ({"schematic": {}, "path": "x.psice.json", "analysis": {"kind": "op"}}, "Give either"),
        ({"schematic": {"components": 3}, "analysis": {"kind": "op"}}, "components: "),
        ({"schematic": {"format": "psice-schematic", "version": 1, "doc": None},
          "analysis": {"kind": "op"}}, "does not follow the format"),
        ({"schematic": {}, "analysis": {"kind": "noise"}}, "The analysis is not valid"),
        ({"schematic": {}}, "The analysis is not valid"),
        ({"schematic": {}, "analysis": {"kind": "tran", "stop_time": -1}}, "stop_time"),
        ({"path": "notes.txt", "analysis": {"kind": "op"}}, "Only .psice, .json files"),
        ({"path": "missing.psice", "analysis": {"kind": "op"}}, "Cannot read"),
    ],
)  # fmt: skip
def test_build_netlist_refuses(arguments: dict, message: str) -> None:
    assert message in refused("build_netlist", **arguments)


def test_unreadable_files(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    bad = tmp_path / "bad.psice"
    bad.write_text("{", encoding="utf-8")
    assert "not valid JSON" in refused("build_netlist", path=str(bad), analysis={"kind": "op"})
    monkeypatch.setattr(tools, "MAX_SCHEMATIC_BYTES", 0)
    assert "larger than" in refused("build_netlist", path=str(bad), analysis={"kind": "op"})


# --- import_asc --------------------------------------------------------------------------------


def test_import_asc_from_a_path() -> None:
    result = ok("import_asc", path=str(FIXTURES / "rc_tran" / "circuit.asc"))
    assert result["ok"] is True
    assert result["file"]["format"] == "psice-schematic"
    assert result["file"]["doc"]["title"] == "circuit"
    assert result["analysis"]["kind"] == "tran"
    # The imported schematic is ready for the other tools.
    assert ok("build_netlist", schematic=result["file"], analysis=result["analysis"])["ok"]


def test_import_asc_from_text() -> None:
    text = (FIXTURES / "lowpass_ac" / "circuit.asc").read_text("utf-8")
    result = ok("import_asc", text=text, title="Filtre")
    assert result["file"]["doc"]["title"] == "Filtre"


@pytest.mark.parametrize(
    ("arguments", "message"),
    [
        ({}, "Give either `text`"),
        ({"text": "x", "path": "a.asc"}, "Give either `text`"),
        ({"path": "a.txt"}, "Only .asc files"),
    ],
)
def test_import_asc_refuses(arguments: dict, message: str) -> None:
    assert message in refused("import_asc", **arguments)


def test_import_asc_unreadable() -> None:
    # Not an LTspice file: no schematic, and the reason in French, as for the editor.
    result = ok("import_asc", text="hello world")
    assert result["ok"] is False and result["file"] is None
    assert [e["code"] for e in result["errors"]] == ["IMPORT_UNREADABLE"]


def test_import_asc_too_large(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    path = tmp_path / "big.asc"
    path.write_bytes(b"Version 4\n" * 10)
    monkeypatch.setattr(tools, "MAX_ASC_BYTES", 5)
    assert "larger than" in refused("import_asc", path=str(path))


def test_import_asc_decoding_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(_: bytes) -> str:
        raise tools.AscFormatError(
            "Le fichier est trop volumineux pour un schéma LTspice.", "too_large"
        )

    monkeypatch.setattr(tools, "decode", refuse)
    path = tmp_path / "a.asc"
    path.write_bytes(b"Version 4\n")
    assert "trop volumineux" in refused("import_asc", path=str(path))


# --- Summary of a simulation (no ngspice: the fixture results) ----------------------------------


def result_of(name: str, file: str = "result.json") -> SimulationResult:
    return SimulationResult.model_validate(fixture(name, file))


def test_op_summary() -> None:
    summary = summarize(result_of("divider_op"), None, 10)
    assert summary["ok"] is True and "axis" not in summary
    out = next(t for t in summary["traces"] if t["name"] == "v(out)")
    assert out == {"name": "v(out)", "kind": "voltage", "unit": "V", "net": "out", "value": 5.0}


def test_tran_summary() -> None:
    result = result_of("rc_tran")
    summary = summarize(result, ["v(out)"], 5)
    assert summary["axis"]["name"] == "time" and summary["axis"]["stop"] == pytest.approx(0.005)
    (out,) = summary["traces"]
    values = next(t.values for t in result.traces if t.name == "v(out)")
    assert out["min"] == min(values) and out["max"] == max(values) and out["last"] == values[-1]
    assert len(out["samples"]) == 5
    assert out["samples"][0][0] == result.axis.values[0]  # type: ignore[union-attr]
    assert out["samples"][-1] == [result.axis.values[-1], values[-1]]  # type: ignore[union-attr]


def test_ac_summary() -> None:
    summary = summarize(result_of("lowpass_ac"), ["out"], 3)  # a net name works too
    (out,) = summary["traces"]
    assert summary["axis"]["unit"] == "Hz"
    assert out["gain_db_first"] == pytest.approx(0, abs=0.1)  # flat at low frequency
    assert out["gain_db_last"] < -20
    assert out["samples_columns"] == ["frequency", "gain_db", "phase_deg"]
    assert out["samples"][-1][2] < -45  # phase of a low-pass filter
    # The -3 dB point of the fixture's RC filter: 1 / (2 pi R C), within one point (20/decade).
    schematic = fixture("lowpass_ac", "schematic.json")
    r = next(c for c in schematic["components"] if c["type"] == "resistor")["params"]["resistance"]
    c = next(c for c in schematic["components"] if c["type"] == "capacitor")["params"][
        "capacitance"
    ]
    from app.netlist.values import parse_value

    expected = 1 / (2 * math.pi * parse_value(r) * parse_value(c))
    assert out["cutoff_3db_after_max"] == pytest.approx(expected, rel=0.01)


def test_ac_summary_of_a_null_signal() -> None:
    result = result_of("lowpass_ac")
    result.traces[0].values = [0.0] * len(result.traces[0].values)
    result.traces[0].imag = None
    summary = summarize(result, [result.traces[0].name], 2)
    assert summary["traces"][0]["gain_db_max"] is None  # -inf dB is not JSON


def test_unknown_signals_are_reported() -> None:
    summary = summarize(result_of("divider_op"), ["v(out)", "v(nowhere)"], 0)
    assert [t["name"] for t in summary["traces"]] == ["v(out)"]
    assert summary["unknown_signals"] == ["v(nowhere)"]
    assert "v(in)" in summary["available_signals"]


def test_a_trace_without_values() -> None:
    result = result_of("divider_op")
    result.traces[0].values = []
    assert "value" not in summarize(result, None, 0)["traces"][0]


@pytest.mark.parametrize(
    ("count", "samples", "expected"),
    [
        (0, 5, []),
        (10, 0, []),
        (10, 1, [9]),
        (1, 5, [0]),
        (5, 10, [0, 1, 2, 3, 4]),
        (11, 3, [0, 5, 10]),
    ],
)
def test_indices(count: int, samples: int, expected: list[int]) -> None:
    assert indices(count, samples) == expected


@pytest.mark.parametrize(
    ("arguments", "message"),
    [
        ({"samples": -1}, "`samples` must be"),
        ({"samples": 201}, "`samples` must be"),
        ({"samples": True}, "`samples` must be"),
        ({"samples": 2.5}, "`samples` must be"),
        ({"signals": "v(out)"}, "`signals` must be a list"),
        ({"signals": [1]}, "`signals` must be a list"),
    ],
)
def test_simulate_refuses(arguments: dict, message: str) -> None:
    schematic = fixture("divider_op", "schematic.json")
    assert message in refused("simulate", schematic=schematic, analysis={"kind": "op"}, **arguments)


def test_simulate_returns_the_netlist_errors() -> None:
    # A wrong circuit never reaches ngspice: the errors come back as for the editor.
    schematic = fixture("divider_op", "schematic.json")
    schematic["components"] = [c for c in schematic["components"] if c["type"] != "ground"]
    result = ok("simulate", schematic=schematic, analysis={"kind": "op"})
    assert result["ok"] is False and result["traces"] == []
    assert "NO_GROUND" in [e["code"] for e in result["errors"]]


def test_simulate_calls_the_engine_like_the_route(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = result_of("divider_op")
    monkeypatch.setattr(main_module, "run_simulation", lambda netlist, analysis, **_: fake)
    result = ok(
        "simulate", schematic=fixture("divider_op", "schematic.json"), analysis={"kind": "op"}
    )
    assert {t["name"]: t["value"] for t in result["traces"]}["v(out)"] == 5.0
    assert "stopped_after_seconds" not in result


def test_simulate_stops_a_simulation_that_takes_too_long(monkeypatch: pytest.MonkeyPatch) -> None:
    # The MCP server has no Stop button: after SIMULATION_TIMEOUT_SECONDS it stops the engine
    # the same way, and says so.
    def slow(netlist, analysis, *, cancel_event, **_):  # type: ignore[no-untyped-def]
        assert cancel_event.wait(5), "the simulation was never stopped"
        return SimulationResult(analysis="op", errors=[CANCELLED])  # what the engine answers

    monkeypatch.setattr(main_module, "run_simulation", slow)
    monkeypatch.setattr(tools, "SIMULATION_TIMEOUT_SECONDS", 0.05)
    result = ok(
        "simulate", schematic=fixture("divider_op", "schematic.json"), analysis={"kind": "op"}
    )
    assert result["ok"] is False and result["stopped_after_seconds"] == 0.05


def test_simulate_keeps_a_result_that_ends_as_the_timer_goes_off(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The timer goes off, but the engine had finished: the result is complete, not stopped.
    fake = result_of("divider_op")

    def just_in_time(netlist, analysis, *, cancel_event, **_):  # type: ignore[no-untyped-def]
        assert cancel_event.wait(5), "the timer never went off"
        return fake

    monkeypatch.setattr(main_module, "run_simulation", just_in_time)
    monkeypatch.setattr(tools, "SIMULATION_TIMEOUT_SECONDS", 0.05)
    result = ok(
        "simulate", schematic=fixture("divider_op", "schematic.json"), analysis={"kind": "op"}
    )
    assert result["ok"] is True and "stopped_after_seconds" not in result


def test_simulate_refuses_a_wrong_step() -> None:
    schematic = fixture("divider_op", "schematic.json")
    message = refused("simulate", schematic=schematic, analysis={"kind": "op"}, step={"x": 1})
    assert message.startswith("The step is not valid")


def test_a_transfer_function_is_summarized() -> None:
    result = summarize(result_of("divider_op", "result_tf.json"), None, 3)
    assert result["analysis"] == "tf" and result["traces"] == []
    assert result["transfer"]["gain"] == pytest.approx(0.5)
    assert result["transfer"]["gain_unit"] == "V/V"
    assert result["transfer"]["input_resistance"] == pytest.approx(2000)


def test_a_noise_analysis_is_summarized() -> None:
    result = summarize(result_of("divider_op", "result_noise.json"), None, 3)
    noise = result["noise"]
    assert noise["output_total"] == pytest.approx(9.1e-7, rel=1e-2)
    assert (noise["output_unit"], noise["output_total_unit"]) == ("V/√Hz", "V")
    assert noise["samples_columns"] == ["frequency", "output", "input"]
    assert [round(f) for f, _, _ in noise["samples"]] == [10, 1000, 100000]
    assert noise["samples"][0][1] == pytest.approx(2.88e-9, rel=1e-2)  # sqrt(4kT x 500 ohms)
    assert "output_spectrum" not in noise  # only the samples


def test_a_sweep_gives_one_summary_per_value() -> None:
    result = summarize(result_of("lowpass_ac", "result_step.json"), ["v(out)"], 2)
    assert result["sweep"]["component_id"] == "c3" and result["traces"] == []
    assert [s["value"] for s in result["steps"]] == [100e-9, 159.15e-9, 330e-9]
    assert all([t["name"] for t in s["traces"]] == ["v(out)"] for s in result["steps"])
    # A larger capacitor: a lower cutoff frequency.
    cutoffs = [s["traces"][0]["cutoff_3db_after_max"] for s in result["steps"]]
    assert cutoffs == sorted(cutoffs, reverse=True)


# --- With the real ngspice ---------------------------------------------------------------------


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
@pytest.mark.parametrize("name", ["divider_op", "rc_tran", "lowpass_ac", "loaded_divider_dc"])
def test_every_fixture_simulates_end_to_end(name: str) -> None:
    result = ok(
        "simulate",
        path=str(FIXTURES / name / "schematic.json"),
        analysis=fixture(name, "analysis.json"),
        samples=3,
    )
    expected = result_of(name)
    assert result["ok"] is True and result["analysis"] == expected.analysis
    assert [t["name"] for t in result["traces"]] == [t.name for t in expected.traces]
    if name == "divider_op":
        assert {t["name"]: t["value"] for t in result["traces"]}["v(out)"] == pytest.approx(5.0)
    else:
        first = expected.traces[1]
        summary = result["traces"][1]
        if name == "lowpass_ac":
            assert summary["gain_db_first"] == pytest.approx(
                20 * math.log10(abs(complex(first.values[0], (first.imag or [0])[0]))), abs=0.01
            )
        else:
            assert summary["last"] == pytest.approx(first.values[-1], rel=1e-3, abs=1e-9)


def test_tool_error_is_an_exception() -> None:
    with pytest.raises(ToolError):
        tools.load_schematic({})


@pytest.mark.parametrize(
    ("db", "expected"),
    [
        ([0.0, -6.0], 10**0.5),  # halfway in dB -> halfway in log(f)
        ([0.0, float("-inf")], 10.0),  # no slope to follow: the point itself
        ([-3.0, -3.0], 10.0),
    ],
)
def test_crossing(db: list[float], expected: float) -> None:
    assert tools.crossing([1.0, 10.0], db, 1, -3.0) == pytest.approx(expected)


def test_nan_and_infinity_never_reach_the_json() -> None:
    # A diverging circuit can give NaN / inf: JSON has neither (review of #432).
    result = result_of("rc_tran")
    out = next(t for t in result.traces if t.name == "v(out)")
    out.values[0] = math.nan
    out.values[-1] = math.inf
    summary = summarize(result, ["v(out)"], 2)
    (trace,) = summary["traces"]
    assert trace["first"] is None and trace["last"] is None
    assert trace["samples"][0][1] is None
    assert math.isfinite(trace["min"]) and math.isfinite(trace["max"])
    result = result_of("divider_op")
    result.traces[0].values = [math.nan]
    assert summarize(result, None, 0)["traces"][0]["value"] is None
    result.traces[0].values = [math.nan, math.nan]
    result.analysis = "dc"
    only_nan = summarize(result, [result.traces[0].name], 0)["traces"][0]
    assert only_nan["min"] is None and only_nan["max"] is None


def test_the_protocol_cleans_what_a_tool_forgets() -> None:
    server = Server(name="t", version="0", instructions="")
    server.add_tool(
        Tool("nan", "NaN", "", {"type": "object"}, lambda _: {"x": [math.nan, (1.0, math.inf)]})
    )
    stdin = io.BytesIO(
        b'{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "nan"}}\n'
    )
    stdout = io.BytesIO()
    server.serve(stdin, stdout)
    answer = json.loads(stdout.getvalue())  # strict JSON: would fail on NaN
    assert answer["result"]["structuredContent"] == {"x": [None, [1.0, None]]}


@pytest.mark.parametrize(
    ("request_id", "result"),
    [
        (1, {"ok": True, "x": [1.5, None, "é"]}),
        (2, {"x": [math.nan, (1.0, math.inf)]}),  # cleaned, then written once
        # The text of the hole inside the result and inside the id: still in the right place.
        ('"structuredContent": {}', {"note": '"structuredContent": {}', "deep": {"a": {}}}),
        (3, {}),
    ],
)
def test_a_tool_result_is_written_once_and_as_before(request_id: Any, result: dict) -> None:
    """encode() puts the JSON of the text content in place of structuredContent (#534): the
    bytes must be those of serializing the whole answer."""
    server = Server(name="t", version="0", instructions="")
    server.add_tool(Tool("t", "T", "", {"type": "object"}, lambda _: result))
    request = {"jsonrpc": "2.0", "id": request_id, "method": "tools/call", "params": {"name": "t"}}
    answer = server.handle(request)
    assert answer is not None
    expected = json.dumps(protocol.json_safe(answer), ensure_ascii=False, allow_nan=False)
    assert protocol.encode(answer) == expected.encode("utf-8")
    decoded = json.loads(protocol.encode(answer))
    assert json.loads(decoded["result"]["content"][0]["text"]) == protocol.json_safe(result)


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
@pytest.mark.parametrize(("analysis", "key"), [("analysis_tf.json", "transfer"),
                                               ("analysis_noise.json", "noise")])  # fmt: skip
def test_tf_and_noise_simulate_end_to_end(analysis: str, key: str) -> None:
    # Before #609/#610 reached the MCP server, these went to run_simulation and failed.
    result = ok(
        "simulate",
        path=str(FIXTURES / "divider_op" / "schematic.json"),
        analysis=fixture("divider_op", analysis),
    )
    assert result["ok"] is True and result["errors"] == []
    expected = fixture("divider_op", analysis.replace("analysis", "result"))[key]
    if key == "transfer":
        assert result[key]["gain"] == pytest.approx(expected["gain"])
    else:
        assert result[key]["output_total"] == pytest.approx(expected["output_total"])


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_a_temperature_sweep_simulates_end_to_end() -> None:
    result = ok(
        "simulate",
        path=str(FIXTURES / "half_wave_rectifier" / "schematic.json"),
        analysis={"kind": "dc", "source_id": "c1", "start": 0, "stop": 5, "step": 0.5},
        step={"target": "temperature", "values": {"kind": "list", "values": [-20, 80]}},
        signals=["v(out)"],
        samples=1,
    )
    assert result["ok"] is True and result["sweep"]["unit"] == "°C"
    cold, hot = (s["traces"][0]["last"] for s in result["steps"])
    assert hot > cold  # the diode drops less when it is hot: more voltage on the load
