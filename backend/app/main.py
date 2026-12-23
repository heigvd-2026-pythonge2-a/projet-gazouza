"""FastAPI entry point. Run with `uv run uvicorn app.main:app --reload`."""

import asyncio
import contextlib
import logging
import math
import threading
from collections.abc import AsyncIterator, Callable
from typing import Any

from fastapi import Depends, FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.concurrency import run_in_threadpool
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.imports import router as imports_router
from app.api.library import router as library_router
from app.api.models import router as models_router
from app.api.noise import run_noise
from app.api.step import run_step
from app.api.text import refuse_invalid_text
from app.api.transfer import run_tf
from app.engines import run_simulation
from app.models import (
    Analysis,
    Diagnostic,
    NetlistResult,
    NoiseAnalysis,
    SimulationEvent,
    SimulationProgress,
    SimulationProgressEvent,
    SimulationRequest,
    SimulationResult,
    SimulationResultEvent,
    TfAnalysis,
)
from app.netlist.behavioral import formula_warnings
from app.netlist.connectivity import Nodes
from app.netlist.generate import generate_netlist as build_netlist
from app.netlist.generate import netlist_and_nodes
from app.netlist.leds import led_warnings
from app.netlist.node_names import restore_result

logger = logging.getLogger(__name__)

# The largest request body: a schematic or an .asc file is far smaller (the .asc import stops at
# 1 MiB). A bigger body is refused before it is read in memory.
MAX_REQUEST_BYTES = 8 * 1024 * 1024


class BodyLimit:
    """Refuse a request body larger than `limit` with HTTP 413: by its Content-Length, or
    while it is received when it has none (chunked)."""

    def __init__(self, app: ASGIApp, limit: int = MAX_REQUEST_BYTES) -> None:
        self.app = app
        self.limit = limit

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        length = dict(scope["headers"]).get(b"content-length")
        if length is not None and (not length.isdigit() or int(length) > self.limit):
            await _too_large(scope, receive, send)
            return
        received = 0
        refused = False  # the 413 is sent: whatever the route answers next is dropped

        async def limited() -> Message:
            nonlocal received, refused
            if refused:  # the route reads again after the 413: nothing more is read
                return {"type": "http.disconnect"}
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.limit:
                    refused = True
                    await _too_large(scope, receive, send)
                    return {"type": "http.disconnect"}  # the route stops reading
            return message

        async def guarded(message: Message) -> None:
            if not refused:
                await send(message)

        try:
            await self.app(scope, limited, guarded)
        except Exception:
            if not refused:  # a real error: the server reports it
                raise


async def _too_large(scope: Scope, receive: Receive, send: Send) -> None:
    response = JSONResponse({"detail": "Requête trop volumineuse."}, status_code=413)
    await response(scope, receive, send)


app = FastAPI(title="Psice API", version="0.1.0", dependencies=[Depends(refuse_invalid_text)])
app.add_middleware(BodyLimit)
app.include_router(library_router)
app.include_router(imports_router)
app.include_router(models_router)


def _finite(value: Any) -> Any:
    """`value` with every infinite or NaN float written as text ('inf'), which JSON can carry."""
    if isinstance(value, float) and not math.isfinite(value):
        return str(value)
    if isinstance(value, dict):
        return {key: _finite(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_finite(item) for item in value]
    return value


@app.exception_handler(RequestValidationError)
async def validation_error(_request: Request, error: RequestValidationError) -> JSONResponse:
    """FastAPI's usual 422, but one that can echo `1e999` or NaN back (its own answers 500)."""
    return JSONResponse(
        status_code=422, content={"detail": _finite(jsonable_encoder(error.errors()))}
    )


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/netlist")
def generate_netlist(request: SimulationRequest) -> NetlistResult:
    """Schematic + analysis -> SPICE netlist (with its analysis line). Owner: Damien."""
    # A wrong circuit is not an HTTP error: the answer is 200 with `errors` filled in.
    return build_netlist(request.schematic, request.analysis)


DISCONNECT_POLL_SECONDS = 0.1


async def _cancel_when_disconnected(http_request: Request, cancel: threading.Event) -> None:
    """Set `cancel` as soon as the client is gone (the Stop button aborts the request)."""
    while not cancel.is_set():
        if await http_request.is_disconnected():
            cancel.set()
            return
        await asyncio.sleep(DISCONNECT_POLL_SECONDS)


@app.post("/api/simulate")
async def simulate(request: SimulationRequest, http_request: Request) -> SimulationResult:
    """Schematic + analysis -> results. Owners: Damien (route), Antoine (engine)."""
    # The engine runs in a thread while this coroutine watches the connection: when the user
    # stops the simulation, ngspice is killed instead of running on without anyone waiting (#241).
    cancel = threading.Event()
    watcher = asyncio.create_task(_cancel_when_disconnected(http_request, cancel))
    try:
        return await run_in_threadpool(_simulate, request, cancel)
    finally:
        cancel.set()  # also ends the watcher; harmless once the engine is done
        watcher.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await watcher


ProgressCallback = Callable[[SimulationProgress], None]

# The stream sends at most one progress line per interval: ngspice reports far more often.
PROGRESS_INTERVAL_SECONDS = 0.2


# Each line is one SimulationEvent: FastAPI cannot infer that for a streamed body (it would say
# "string"). response_model still puts the event models in the OpenAPI components.
_EVENT_SCHEMA = {
    "type": "object",
    "oneOf": [
        {"$ref": "#/components/schemas/SimulationProgressEvent"},
        {"$ref": "#/components/schemas/SimulationResultEvent"},
    ],
    "discriminator": {
        "propertyName": "type",
        "mapping": {
            "progress": "#/components/schemas/SimulationProgressEvent",
            "result": "#/components/schemas/SimulationResultEvent",
        },
    },
}


class NDJSONResponse(StreamingResponse):
    """One JSON object per line (application/x-ndjson)."""

    media_type = "application/x-ndjson"


@app.post(
    "/api/simulate/stream",
    response_model=SimulationEvent,
    response_class=NDJSONResponse,
    responses={
        200: {
            "description": "0 or more `progress` lines, then exactly 1 `result` line.",
            "content": {"application/x-ndjson": {"schema": _EVENT_SCHEMA}},
        }
    },
)
async def simulate_stream(request: SimulationRequest, http_request: Request) -> NDJSONResponse:
    """Same as POST /api/simulate, with live progress lines before the result (#548)."""
    # A body that does not validate is still HTTP 422, before the stream starts.
    return NDJSONResponse(
        _simulation_events(request, http_request),
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


async def _simulation_events(
    request: SimulationRequest, http_request: Request
) -> AsyncIterator[str]:
    cancel = threading.Event()
    # Written by the engine thread, read here: a plain reference swap is atomic in Python.
    latest: list[SimulationProgress | None] = [None]

    def on_progress(progress: SimulationProgress) -> None:
        latest[0] = progress

    engine = asyncio.ensure_future(run_in_threadpool(_simulate, request, cancel, on_progress))
    watcher = asyncio.create_task(_cancel_when_disconnected(http_request, cancel))
    sent: SimulationProgress | None = None
    try:
        while not engine.done():
            await asyncio.wait({engine}, timeout=PROGRESS_INTERVAL_SECONDS)
            progress = latest[0]
            # By value: the engine may build a new, equal object for each ngspice line.
            if not engine.done() and progress is not None and progress != sent:
                sent = progress
                yield _ndjson_line(SimulationProgressEvent(progress=progress))
        try:
            result = engine.result()
        except Exception:
            # The progress lines are already sent: an HTTP 500 is no longer possible, and a cut
            # stream would leave the editor waiting. The last line is a failed result instead.
            logger.exception("Simulation failed unexpectedly")
            result = _unexpected_failure(request)
        yield _ndjson_line(SimulationResultEvent(result=result))
    finally:
        # Stop button (the client closes the stream) or end of the result: ngspice must stop.
        cancel.set()
        watcher.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await watcher
        # Stream closed early: nobody awaits the engine any more. Read its outcome when it ends
        # so that an unexpected error is not reported as "exception was never retrieved".
        engine.add_done_callback(_ignore_outcome)


def _unexpected_failure(request: SimulationRequest) -> SimulationResult:
    return SimulationResult(
        analysis=request.analysis.kind,
        errors=[
            Diagnostic(
                code="SIMULATION_FAILED",
                message="La simulation s'est arrêtée sur une erreur inattendue de Psice.",
                params={"variant": "unexpected"},
            )
        ],
    )


def _ignore_outcome(future: "asyncio.Future[SimulationResult]") -> None:
    if not future.cancelled():
        future.exception()


def _ndjson_line(event: SimulationProgressEvent | SimulationResultEvent) -> str:
    return event.model_dump_json() + "\n"


# At most this many simulations at once: each one is an ngspice process (a sweep runs several).
# The others wait for a free place, or give up when their client leaves.
MAX_SIMULATIONS = 4
_simulations = threading.BoundedSemaphore(MAX_SIMULATIONS)
WAIT_POLL_SECONDS = 0.1


def _simulate(
    request: SimulationRequest,
    cancel: threading.Event,
    on_progress: ProgressCallback | None = None,
) -> SimulationResult:
    while not _simulations.acquire(timeout=WAIT_POLL_SECONDS):
        if cancel.is_set():  # stopped while waiting: nobody reads the result
            return SimulationResult(
                analysis=request.analysis.kind,
                errors=[
                    Diagnostic(
                        code="SIMULATION_FAILED",
                        message="La simulation a été arrêtée.",
                        params={"variant": "cancelled"},
                    )
                ],
            )
    try:
        return _simulate_now(request, cancel, on_progress)
    finally:
        _simulations.release()


def simulate_request(
    request: SimulationRequest,
    cancel: threading.Event,
    on_progress: ProgressCallback | None = None,
) -> SimulationResult:
    """The steps of POST /api/simulate for one request, without waiting for a free slot: also
    used by the MCP server (`app/mcp/tools.py`), which runs one request at a time."""
    return _simulate_now(request, cancel, on_progress)


def _simulate_now(
    request: SimulationRequest,
    cancel: threading.Event,
    on_progress: ProgressCallback | None,
) -> SimulationResult:
    # Netlist errors stop here: the engine returns them without starting ngspice.
    # ngspice errors come back as diagnostics too: always HTTP 200.
    netlist, nodes = netlist_and_nodes(request.schematic, request.analysis)
    result = _run_analysis(request, netlist, nodes, cancel, on_progress)
    # A formula like '1/(v(in)-5)' is only known to be wrong once v(in) is computed (#765).
    result.warnings += formula_warnings(request.schematic, result, nodes)
    # The engine knows the label 'v+' as 'v_p' (#741): the answer names it as the student did.
    return restore_result(result, nodes.shown if nodes is not None else {})


def _run_analysis(
    request: SimulationRequest,
    netlist: NetlistResult,
    nodes: Nodes | None,
    cancel: threading.Event,
    on_progress: ProgressCallback | None,
) -> SimulationResult:
    if isinstance(request.analysis, TfAnalysis):  # three numbers, no curves (#609)
        return run_tf(netlist, nodes, request.analysis, cancel, stepped=request.step is not None)
    if isinstance(request.analysis, NoiseAnalysis):  # spectra, not traces (#610)
        stepped = request.step is not None
        return run_noise(netlist, nodes, request.analysis, cancel, on_progress, stepped=stepped)
    if request.step is not None:  # one run per value (#608)
        result = run_step(
            request.schematic,
            request.analysis,
            request.step,
            netlist,
            cancel,
            on_progress=on_progress,  # step / step_count for the editor (#608)
        )
        for step in result.steps:  # a LED may only burn out for some of the values
            one = SimulationResult(analysis=result.analysis, axis=step.axis, traces=step.traces)
            for warning in led_warnings(request.schematic, one, nodes=nodes):
                _keep_worst(result.warnings, warning)
        return result
    result = _run_engine(netlist, request.analysis, cancel, on_progress)
    # A LED that would burn out is only known once the currents are computed (#293).
    result.warnings += led_warnings(request.schematic, result, nodes=nodes)
    return result


# The number that says how bad a LED warning is, by code.
LED_SEVERITY = {"LED_OVERCURRENT": "current_ma", "LED_REVERSE_VOLTAGE": "voltage_v"}


def _keep_worst(warnings: list[Diagnostic], new: Diagnostic) -> None:
    """Add a LED warning of one step of a sweep: one per LED and code, the worst value of all
    the steps (the message names the current, so it differs from one value to the next)."""
    key = LED_SEVERITY.get(new.code)
    for i, old in enumerate(warnings):
        if (old.code, old.targets) == (new.code, new.targets):
            if key and float(new.params.get(key, 0)) > float(old.params.get(key, 0)):
                warnings[i] = new
            return
    warnings.append(new)


def _run_engine(
    netlist: NetlistResult,
    analysis: Analysis,
    cancel: threading.Event,
    on_progress: ProgressCallback | None,
) -> SimulationResult:
    """Run ngspice, forwarding live progress to ``on_progress`` when provided (#242)."""
    return run_simulation(netlist, analysis, cancel_event=cancel, on_progress=on_progress)
