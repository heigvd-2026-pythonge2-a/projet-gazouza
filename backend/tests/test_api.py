import asyncio
import contextlib
import json
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import TypeAdapter

import app.main as main_module
from app.engines import NgspiceNotFoundError, locate_ngspice
from app.main import app
from app.models import (
    Analysis,
    LibraryComponent,
    NetlistResult,
    SimulationProgress,
    SimulationResult,
)

client = TestClient(app)

FIXTURES_DIR = Path(__file__).resolve().parents[2] / "shared" / "fixtures"
EMPTY_REQUEST = {"schematic": {"version": 2}, "analysis": {"kind": "op"}}


def fixture_request(circuit: str) -> dict:
    folder = FIXTURES_DIR / circuit
    return {
        "schematic": json.loads((folder / "schematic.json").read_text("utf-8")),
        "analysis": json.loads((folder / "analysis.json").read_text("utf-8")),
    }


def test_health() -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


# Every circuit of shared/fixtures/ (audit #697: the route was only tested with rc_tran).
CIRCUITS = sorted(p.name for p in FIXTURES_DIR.iterdir() if (p / "schematic.json").is_file())


def test_the_eight_fixtures_are_tested() -> None:
    assert len(CIRCUITS) == 8, CIRCUITS


@pytest.mark.parametrize("circuit", CIRCUITS)
def test_netlist_of_a_fixture(circuit: str) -> None:
    response = client.post("/api/netlist", json=fixture_request(circuit))
    expected = json.loads((FIXTURES_DIR / circuit / "netlist.json").read_text("utf-8"))
    assert response.status_code == 200
    assert response.json() == expected


def test_wrong_circuit_is_not_an_http_error() -> None:
    response = client.post("/api/netlist", json=EMPTY_REQUEST)
    assert response.status_code == 200
    body = response.json()
    assert body["netlist"] == ""
    assert [e["code"] for e in body["errors"]] == ["NO_GROUND"]


def test_infinite_analysis_value_is_not_a_server_error() -> None:
    # JSON numbers such as 1e999 become infinity: a user error (200), not a crash (500).
    body = json.dumps(fixture_request("rc_tran")).replace(
        '"stop_time": 0.005', '"stop_time": 1e999'
    )
    for route in ("/api/netlist", "/api/simulate"):
        response = client.post(route, content=body, headers={"Content-Type": "application/json"})
        assert response.status_code == 200
        assert [e["code"] for e in response.json()["errors"]] == ["BAD_VALUE"]


def test_value_with_a_huge_exponent_is_not_a_server_error() -> None:
    # "1e" + 5000 digits: more than int() converts, it was an HTTP 500 (#314).
    request = fixture_request("divider_op")
    resistor = next(c for c in request["schematic"]["components"] if c["type"] == "resistor")
    resistor["params"]["resistance"] = "1e" + "9" * 5000
    client_500 = TestClient(app, raise_server_exceptions=False)
    for route in ("/api/netlist", "/api/simulate"):
        response = client_500.post(route, json=request)
        assert response.status_code == 200
        errors = response.json()["errors"]
        assert [e["code"] for e in errors] == ["BAD_VALUE"]
        assert errors[0]["targets"] == [{"comp": resistor["id"]}]
        # The message quotes only the start of the value, not its 5000 digits.
        assert "« 1e9999999999999999999999999999… »" in errors[0]["message"]
        assert len(errors[0]["message"]) < 120


def test_netlist_rejects_malformed_json() -> None:
    response = client.post("/api/netlist", json={"schematic": {"version": 1}})
    assert response.status_code == 422


def read_result(circuit: str) -> SimulationResult:
    return SimulationResult.model_validate_json(
        (FIXTURES_DIR / circuit / "result.json").read_text("utf-8")
    )


def test_simulate_passes_the_netlist_to_the_engine(monkeypatch: pytest.MonkeyPatch) -> None:
    # Without ngspice: a fake engine checks what the route gives it.
    seen = {}

    def fake_engine(
        netlist_result: NetlistResult, analysis: Analysis, **_: object
    ) -> SimulationResult:
        seen["netlist"], seen["analysis"] = netlist_result.netlist, analysis
        return read_result("divider_op")

    monkeypatch.setattr(main_module, "run_simulation", fake_engine)
    response = client.post("/api/simulate", json=fixture_request("divider_op"))

    assert response.status_code == 200
    assert response.json() == read_result("divider_op").model_dump(mode="json")
    assert seen["netlist"] == (FIXTURES_DIR / "divider_op" / "netlist.cir").read_text("utf-8")
    assert seen["analysis"].kind == "op"


def test_simulate_returns_netlist_errors_without_ngspice() -> None:
    response = client.post("/api/simulate", json=EMPTY_REQUEST)
    assert response.status_code == 200
    body = response.json()
    assert body["traces"] == []
    assert [e["code"] for e in body["errors"]] == ["NO_GROUND"]


def has_ngspice() -> bool:
    try:
        locate_ngspice()
    except NgspiceNotFoundError:
        return False
    return True


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
@pytest.mark.parametrize("circuit", CIRCUITS)
def test_simulate_with_real_ngspice_matches_the_fixture(circuit: str) -> None:
    # The whole chain: schematic -> netlist (Damien) -> ngspice (Antoine) -> results.
    response = client.post("/api/simulate", json=fixture_request(circuit))
    result = SimulationResult.model_validate(response.json())
    expected = read_result(circuit)

    assert response.status_code == 200
    assert result.errors == []
    assert [t.name for t in result.traces] == [t.name for t in expected.traces]
    for got, want in zip(result.traces, expected.traces, strict=True):
        assert (got.net, got.component_id) == (want.net, want.component_id)
        assert got.values == pytest.approx(want.values, rel=1e-6, abs=1e-12), got.name
        # The imaginary part of an AC trace too: with the real part it gives the phase.
        assert (got.imag is None) == (want.imag is None), got.name
        if want.imag is not None:
            assert got.imag == pytest.approx(want.imag, rel=1e-6, abs=1e-12), got.name


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_simulate_with_real_ngspice_gives_the_rc_charge() -> None:
    # tau = RC = 1 ms: v(out) reaches 63 % of 5 V (3.16 V) at t = 1 ms.
    result = SimulationResult.model_validate(
        client.post("/api/simulate", json=fixture_request("rc_tran")).json()
    )
    assert result.axis is not None
    times = result.axis.values
    v_out = next(t for t in result.traces if t.name == "v(out)").values
    at_tau = min(range(len(times)), key=lambda i: abs(times[i] - 1e-3))
    assert v_out[at_tau] == pytest.approx(3.16, abs=0.02)


def test_library_route() -> None:
    response = client.get("/api/library")
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/json"
    assert client.get("/api/library").content == response.content  # built once, sent as is
    library = TypeAdapter(list[LibraryComponent]).validate_python(response.json())

    types = [c.type for c in library]
    assert types == sorted(types)
    assert set(types) >= {"resistor", "capacitor", "voltage_source", "ground", "label"}

    resistor = next(c for c in library if c.type == "resistor")
    assert resistor.prefix == "R"
    assert [(p.name, p.x, p.y) for p in resistor.pins] == [("1", 0, -2), ("2", 0, 2)]
    assert resistor.params[0].default == "1k"

    source = next(c for c in library if c.type == "voltage_source")
    waveform = next(p for p in source.params if p.name == "waveform")
    assert [(o.value, o.label) for o in waveform.options][1] == ("pulse", "Impulsion")


def test_library_is_in_the_contract() -> None:
    # The editor gets its TypeScript types from openapi.json: the schema must be there.
    schemas = client.get("/openapi.json").json()["components"]["schemas"]
    assert {"LibraryComponent", "ParamDef", "ParamOption", "PinDef"} <= set(schemas)
    # The SPICE side stays in the backend: changing a template never changes the contract.
    assert "ComponentType" not in schemas
    assert set(schemas["LibraryComponent"]["properties"]) == {
        "type",
        "label",
        "prefix",
        "pins",
        "params",
    }


def test_library_route_hides_the_spice_side() -> None:
    for component in client.get("/api/library").json():
        assert set(component) == {"type", "label", "prefix", "pins", "params"}


def test_simulate_passes_a_cancel_event_to_the_engine(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: dict[str, object] = {}

    def fake_run(netlist: NetlistResult, analysis: Analysis, **kwargs: object) -> SimulationResult:
        seen.update(kwargs)
        return SimulationResult(analysis="op")

    monkeypatch.setattr(main_module, "run_simulation", fake_run)
    response = client.post("/api/simulate", json=fixture_request("rc_tran"))
    assert response.status_code == 200
    assert isinstance(seen["cancel_event"], threading.Event)


def test_cancel_event_is_set_when_the_client_disconnects() -> None:
    class Gone:
        async def is_disconnected(self) -> bool:
            return True

    cancel = threading.Event()
    asyncio.run(main_module._cancel_when_disconnected(Gone(), cancel))  # type: ignore[arg-type]
    assert cancel.is_set()


def test_stop_kills_a_long_simulation(monkeypatch: pytest.MonkeyPatch) -> None:
    """The route gives up on a client that left: the engine is told to stop (#241)."""
    started = threading.Event()
    stopped = threading.Event()

    def slow_run(netlist: NetlistResult, analysis: Analysis, **kwargs: object) -> SimulationResult:
        cancel = kwargs["cancel_event"]
        assert isinstance(cancel, threading.Event)
        started.set()
        if cancel.wait(timeout=5):
            stopped.set()
        return SimulationResult(analysis="op")

    class LeavesAfterStart:
        async def is_disconnected(self) -> bool:
            return started.is_set()

    monkeypatch.setattr(main_module, "run_simulation", slow_run)
    request = main_module.SimulationRequest.model_validate(fixture_request("rc_tran"))
    asyncio.run(main_module.simulate(request, LeavesAfterStart()))  # type: ignore[arg-type]
    assert stopped.is_set()


def stream_events(request: dict) -> list[dict]:
    response = client.post("/api/simulate/stream", json=request)
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/x-ndjson"
    assert response.text.endswith("\n")
    return [json.loads(line) for line in response.text.splitlines()]


def test_stream_ends_with_the_same_result_as_simulate(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(main_module, "run_simulation", lambda *_, **__: read_result("divider_op"))
    events = stream_events(fixture_request("divider_op"))
    # Mocked engine does not emit progress: only the result line.
    assert events == [
        {
            "type": "result",
            "result": client.post("/api/simulate", json=fixture_request("divider_op")).json(),
        }
    ]


def test_stream_returns_netlist_errors_in_the_result_line() -> None:
    [event] = stream_events(EMPTY_REQUEST)
    assert event["type"] == "result"
    assert [e["code"] for e in event["result"]["errors"]] == ["NO_GROUND"]


def test_stream_rejects_malformed_json_before_streaming() -> None:
    response = client.post("/api/simulate/stream", json={"schematic": {"version": 1}})
    assert response.status_code == 422


def test_stream_sends_progress_lines_then_the_result(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(main_module, "PROGRESS_INTERVAL_SECONDS", 0.01)
    # No sleeps to tune: the fake engine waits until the stream has sent each progress line.
    sent_lines: list[threading.Event] = [threading.Event(), threading.Event()]
    write_line = main_module._ndjson_line

    def counting_line(event: object) -> str:
        line = write_line(event)  # type: ignore[arg-type]
        if '"type":"progress"' in line:
            next(e for e in sent_lines if not e.is_set()).set()
        return line

    def report(step: int) -> SimulationProgress:
        return SimulationProgress(fraction=step / 4, value=step * 1e-3, target=4e-3, unit="s")

    def engine_with_progress(
        netlist: NetlistResult,
        analysis: Analysis,
        cancel: threading.Event,
        on_progress: main_module.ProgressCallback | None,
    ) -> SimulationResult:
        assert on_progress is not None
        on_progress(report(1))
        assert sent_lines[0].wait(timeout=5)
        on_progress(report(1))  # a new object with the same values: not sent again
        time.sleep(0.05)
        on_progress(report(2))
        assert sent_lines[1].wait(timeout=5)
        return SimulationResult(analysis="tran")

    monkeypatch.setattr(main_module, "_ndjson_line", counting_line)
    monkeypatch.setattr(main_module, "_run_engine", engine_with_progress)
    events = stream_events(fixture_request("rc_tran"))

    assert [e["type"] for e in events] == ["progress", "progress", "result"]
    assert events[0]["progress"] == {
        "fraction": 0.25, "value": 1e-3, "target": 4e-3, "unit": "s",
        "step": None, "step_count": None,  # no .step (#608)
    }  # fmt: skip
    assert events[1]["progress"]["fraction"] == 0.5
    assert events[2]["result"]["analysis"] == "tran"


def test_stream_sends_the_step_of_a_sweep(monkeypatch: pytest.MonkeyPatch) -> None:
    # #608: the progress of a .step reaches the editor with `step` and `step_count`, which
    # the engine fills in (#727); the route only has to hand `on_progress` down to it.
    from app.api.step import run_step
    from app.engines import StepRunResult, StepSweepResult

    monkeypatch.setattr(main_module, "PROGRESS_INTERVAL_SECONDS", 0.01)
    sent = threading.Event()
    write_line = main_module._ndjson_line

    def counting_line(event: object) -> str:
        line = write_line(event)  # type: ignore[arg-type]
        if '"type":"progress"' in line:
            sent.set()
        return line

    def sweep(netlist, analysis, config, cancel_event, on_progress=None):  # type: ignore[no-untyped-def]
        assert on_progress is not None
        on_progress(SimulationProgress(fraction=0.5, step=2, step_count=3))
        assert sent.wait(timeout=5)
        runs = [
            StepRunResult(i, value, SimulationResult(analysis="op"))
            for i, value in enumerate(config.values)
        ]
        return StepSweepResult(config.target_kind, config.target, config.unit, [], runs)

    monkeypatch.setattr(main_module, "_ndjson_line", counting_line)
    monkeypatch.setattr(main_module, "run_step", lambda *a, **kw: run_step(*a, **kw, runner=sweep))
    request = fixture_request("divider_op")
    request["step"] = {
        "target": "component",
        "component_id": "c3",
        "values": {"kind": "list", "values": [1000, 2000, 3000]},
    }
    events = stream_events(request)

    assert [e["type"] for e in events] == ["progress", "result"]
    assert (events[0]["progress"]["step"], events[0]["progress"]["step_count"]) == (2, 3)
    assert len(events[1]["result"]["steps"]) == 3


def test_unexpected_engine_error_after_an_early_close_is_read() -> None:
    loop = asyncio.new_event_loop()
    try:
        failed: asyncio.Future[SimulationResult] = loop.create_future()
        failed.set_exception(RuntimeError("boom"))
        main_module._ignore_outcome(failed)  # reads the exception: no "never retrieved" log
        assert failed._log_traceback is False  # type: ignore[attr-defined]
        cancelled: asyncio.Future[SimulationResult] = loop.create_future()
        cancelled.cancel()
        main_module._ignore_outcome(cancelled)
    finally:
        loop.close()


def test_stream_stops_the_engine_when_the_client_leaves(monkeypatch: pytest.MonkeyPatch) -> None:
    """Closing the stream (Stop button) tells ngspice to stop, as for /api/simulate (#241)."""
    started = threading.Event()
    stopped = threading.Event()

    def slow_run(netlist: NetlistResult, analysis: Analysis, **kwargs: object) -> SimulationResult:
        cancel = kwargs["cancel_event"]
        assert isinstance(cancel, threading.Event)
        started.set()
        if cancel.wait(timeout=5):
            stopped.set()
        return SimulationResult(analysis="op")

    class LeavesAfterStart:
        async def is_disconnected(self) -> bool:
            return started.is_set()

    async def read_all() -> list[str]:
        request = main_module.SimulationRequest.model_validate(fixture_request("rc_tran"))
        events = main_module._simulation_events(request, LeavesAfterStart())  # type: ignore[arg-type]
        return [line async for line in events]

    monkeypatch.setattr(main_module, "run_simulation", slow_run)
    lines = asyncio.run(read_all())
    assert stopped.is_set()
    assert json.loads(lines[-1])["type"] == "result"


def test_stream_closed_early_cancels_the_engine(monkeypatch: pytest.MonkeyPatch) -> None:
    started = threading.Event()
    stopped = threading.Event()

    def slow_run(netlist: NetlistResult, analysis: Analysis, **kwargs: object) -> SimulationResult:
        cancel = kwargs["cancel_event"]
        assert isinstance(cancel, threading.Event)
        started.set()
        if cancel.wait(timeout=5):
            stopped.set()
        return SimulationResult(analysis="op")

    class StaysConnected:
        async def is_disconnected(self) -> bool:
            return False

    async def close_after_start() -> None:
        request = main_module.SimulationRequest.model_validate(fixture_request("rc_tran"))
        events = main_module._simulation_events(request, StaysConnected())  # type: ignore[arg-type]
        reader = asyncio.ensure_future(anext(events))
        await asyncio.to_thread(started.wait, 5)
        reader.cancel()  # what Starlette does when the client closes the stream
        with contextlib.suppress(asyncio.CancelledError):
            await reader
        await events.aclose()
        await asyncio.to_thread(stopped.wait, 5)

    monkeypatch.setattr(main_module, "run_simulation", slow_run)
    asyncio.run(close_after_start())
    assert stopped.is_set()


def test_stream_events_are_in_the_contract() -> None:
    spec = client.get("/openapi.json").json()
    assert {"SimulationProgress", "SimulationProgressEvent", "SimulationResultEvent"} <= set(
        spec["components"]["schemas"]
    )
    content = spec["paths"]["/api/simulate/stream"]["post"]["responses"]["200"]["content"]
    refs = [s["$ref"] for s in content["application/x-ndjson"]["schema"]["oneOf"]]
    assert refs == [
        "#/components/schemas/SimulationProgressEvent",
        "#/components/schemas/SimulationResultEvent",
    ]


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_stream_with_real_ngspice_emits_progress_then_result() -> None:
    request = fixture_request("rc_tran")
    # Run long enough for ngspice to flush Reference value lines (~0.25 s each).
    request["analysis"] = {"kind": "tran", "stop_time": 0.6, "max_step": 1e-6}
    events = stream_events(request)
    assert len(events) >= 2
    assert all(e["type"] == "progress" for e in events[:-1])
    assert events[-1]["type"] == "result"
    assert events[-1]["result"]["errors"] == []
