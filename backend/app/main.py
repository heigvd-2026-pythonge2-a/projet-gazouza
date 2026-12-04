"""FastAPI entry point. Run with `uv run uvicorn app.main:app --reload`."""

import asyncio
import contextlib
import threading

from fastapi import FastAPI, Request
from starlette.concurrency import run_in_threadpool

from app.api.imports import router as imports_router
from app.api.library import router as library_router
from app.api.models import router as models_router
from app.engines import run_simulation
from app.models import NetlistResult, SimulationRequest, SimulationResult
from app.netlist.generate import generate_netlist as build_netlist
from app.netlist.generate import netlist_and_nodes
from app.netlist.leds import led_warnings

app = FastAPI(title="Psice API", version="0.1.0")
app.include_router(library_router)
app.include_router(imports_router)
app.include_router(models_router)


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


def _simulate(request: SimulationRequest, cancel: threading.Event) -> SimulationResult:
    # Netlist errors stop here: the engine returns them without starting ngspice.
    # ngspice errors come back as diagnostics too: always HTTP 200.
    netlist, nodes = netlist_and_nodes(request.schematic, request.analysis)
    result = run_simulation(netlist, request.analysis, cancel_event=cancel)
    # A LED that would burn out is only known once the currents are computed (#293).
    result.warnings += led_warnings(request.schematic, result, nodes=nodes)
    return result
