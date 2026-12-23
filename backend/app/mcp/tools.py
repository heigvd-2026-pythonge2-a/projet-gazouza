"""The tools and resources of the Psice MCP server (#430).

Each tool calls the same function as its HTTP route, so an AI gets exactly what the editor
gets: `list_components` (GET /api/library), `build_netlist` (POST /api/netlist), `simulate`
(POST /api/simulate, with a short summary of the curves instead of every point: also `.tf`,
`.noise` and a `.step` sweep) and
`import_asc` (POST /api/import/asc).
"""

import cmath
import json
import math
import threading
from pathlib import Path
from typing import Any

from pydantic import TypeAdapter, ValidationError

from app import main
from app.api.imports import import_ltspice
from app.api.library import library_json_ready
from app.api.text import has_invalid_text
from app.importers.asc_reader import MAX_FILE_BYTES as MAX_ASC_BYTES
from app.importers.asc_reader import AscFormatError, decode
from app.mcp.protocol import Resource, Server, Tool, ToolError
from app.models import (
    Analysis,
    AscImportRequest,
    Diagnostic,
    ParameterStep,
    Schematic,
    SimulationRequest,
    SimulationResult,
    StepResult,
    Trace,
)
from app.netlist.generate import generate_netlist

REPO_DIR = Path(__file__).resolve().parents[3]
FORMAT_SPEC = REPO_DIR / "docs" / "format-schema.md"
FIXTURES_DIR = REPO_DIR / "shared" / "fixtures"

# The editor's file format (frontend/src/store/fileFormat.ts): the schematic inside an envelope.
FILE_FORMAT = "psice-schematic"
FILE_VERSION = 1
MAX_SCHEMATIC_BYTES = 2 * 1024 * 1024

DEFAULT_SAMPLES = 10
# The engine waits up to an hour (the editor has a Stop button). The MCP server answers one
# request at a time and cannot be stopped: a diverging circuit must not block it that long.
SIMULATION_TIMEOUT_SECONDS = 60.0
MAX_SAMPLES = 200
ANALYSIS = TypeAdapter(Analysis)

INSTRUCTIONS = """\
Psice is a circuit simulator for beginners (ngspice inside). With these tools you can list the
components, check a schematic, simulate it and import an LTspice .asc file.

- A schematic is the JSON of a .psice file (older ones: .psice.json): either the file as saved
  by the editor ({"format": "psice-schematic", "version": 1, "doc": {...}}) or the bare schematic
  ({"version": 2, "components": [...], "wires": [...]}). Its format is in the resource
  psice://docs/format-schema; the resources psice://fixtures/... are complete examples.
- Call list_components first: it gives each type, its pins (positions in grid units) and its
  parameters (values are strings with SPICE suffixes: "4.7k", "100n").
- An analysis is one of {"kind": "op"}, {"kind": "tran", "stop_time": 0.01},
  {"kind": "ac", "input_source_id": "<component id>", "start_frequency": 10,
  "stop_frequency": 100000, "points_per_decade": 20} or {"kind": "dc", "source_id": "<id>",
  "start": 0, "stop": 5, "step": 0.1}. Values are SI numbers.
- simulate also does {"kind": "tf", "input_source_id": "<id>", "output_pin": {"comp": "<id>",
  "pin": "1"}} (gain, input and output resistance) and {"kind": "noise", "input_source_id":
  "<id>", "output_pin": {...}, "start_frequency": 10, "stop_frequency": 100000} (noise density
  in V/sqrt(Hz) and total noise). Its optional `step` runs the analysis once per value of a
  component ({"target": "component", "component_id": "<id>", "values": {"kind": "list",
  "values": [1000, 2200]}}) or of the temperature ({"target": "temperature", "values": {"kind":
  "linear", "start": -20, "stop": 80, "step": 50}}, in degrees C).
- Mistakes in the circuit come back as `errors` / `warnings` (code, message in French,
  targets): fix the schematic and try again. Show the messages to the student as they are.
"""


# --- Arguments --------------------------------------------------------------------------------


SCHEMATIC_ARGS: dict[str, Any] = {
    "schematic": {
        "type": "object",
        "description": "The schematic: a .psice file content (envelope or bare v2 schematic).",
    },
    "path": {
        "type": "string",
        "description": "Instead of `schematic`: the path of a .psice file on this computer "
        "(or an older .psice.json).",
    },
}
ANALYSIS_ARG: dict[str, Any] = {
    "type": "object",
    "description": 'The analysis, e.g. {"kind": "tran", "stop_time": 0.005}. See the server '
    "instructions for the kinds.",
    "properties": {"kind": {"type": "string", "enum": ["op", "tran", "ac", "dc", "tf", "noise"]}},
    "required": ["kind"],
}


def readable(error: ValidationError) -> str:
    """Pydantic errors as short lines: 'components.0.position: Field required'."""
    lines = []
    for item in error.errors(include_url=False):
        where = ".".join(str(part) for part in item["loc"]) or "(root)"
        lines.append(f"{where}: {item['msg']}")
    return "\n".join(lines[:20]) + ("\n..." if len(lines) > 20 else "")


def read_file(arguments: dict[str, Any], suffixes: tuple[str, ...], max_bytes: int) -> bytes:
    """The bytes of the file named by `path`: only these suffixes, at most `max_bytes`."""
    path = Path(str(arguments["path"])).expanduser()
    if not path.name.lower().endswith(suffixes):
        raise ToolError(f"Only {', '.join(suffixes)} files can be read, not {path.name!r}.")
    try:
        if path.exists() and not path.is_file():  # a folder named 'x.psice', a device...
            raise ToolError(f"{path} is not a file.")
        if path.stat().st_size > max_bytes:
            raise ToolError(f"{path.name} is larger than {max_bytes // 1024} kB.")
        return path.read_bytes()
    except OSError as exc:
        raise ToolError(f"Cannot read {path}: {exc.strerror or exc}") from exc


def load_schematic(arguments: dict[str, Any]) -> Schematic:
    if ("schematic" in arguments) == ("path" in arguments):
        raise ToolError("Give either `schematic` (the JSON) or `path` (a .psice file).")
    if "path" in arguments:
        data = read_file(arguments, (".psice", ".json"), MAX_SCHEMATIC_BYTES)
        try:
            content = json.loads(data.decode("utf-8-sig"))
        except (ValueError, RecursionError) as exc:
            raise ToolError(f"The file is not valid JSON: {exc}") from exc
        if has_invalid_text(data):
            raise ToolError("The file has an invalid Unicode character.")
    else:
        content = arguments["schematic"]
    if isinstance(content, dict) and content.get("format") == FILE_FORMAT:
        version = content.get("version")
        # As the editor does (store/fileFormat.ts): exactly 1, not missing, not true (== 1).
        if isinstance(version, bool) or version != FILE_VERSION:
            raise ToolError(f"File version {version!r} is not supported.")
        content = content.get("doc")
    try:
        return Schematic.model_validate(content)
    except ValidationError as exc:
        raise ToolError(f"The schematic does not follow the format:\n{readable(exc)}") from exc


def load_analysis(arguments: dict[str, Any]) -> Analysis:
    try:
        return ANALYSIS.validate_python(arguments.get("analysis"))
    except ValidationError as exc:
        raise ToolError(f"The analysis is not valid:\n{readable(exc)}") from exc


def load_step(arguments: dict[str, Any]) -> ParameterStep | None:
    if arguments.get("step") is None:
        return None
    try:
        return ParameterStep.model_validate(arguments["step"])
    except ValidationError as exc:
        raise ToolError(f"The step is not valid:\n{readable(exc)}") from exc


def dump(diagnostics: list[Diagnostic]) -> list[dict[str, Any]]:
    return [d.model_dump(mode="json", exclude_none=True) for d in diagnostics]


# --- Tools ------------------------------------------------------------------------------------


def list_components(_arguments: dict[str, Any]) -> dict[str, Any]:
    return {"components": library_json_ready()}


def build_netlist(arguments: dict[str, Any]) -> dict[str, Any]:
    result = generate_netlist(load_schematic(arguments), load_analysis(arguments))
    return {
        "ok": not result.errors,
        "netlist": result.netlist,
        "errors": dump(result.errors),
        "warnings": dump(result.warnings),
        "nets": result.nets,
        "components": result.components,
    }


def simulate(arguments: dict[str, Any]) -> dict[str, Any]:
    request = SimulationRequest(
        schematic=load_schematic(arguments),
        analysis=load_analysis(arguments),
        step=load_step(arguments),
    )
    samples = arguments.get("samples", DEFAULT_SAMPLES)
    if not isinstance(samples, int) or isinstance(samples, bool) or not 0 <= samples <= MAX_SAMPLES:
        raise ToolError(f"`samples` must be a whole number from 0 to {MAX_SAMPLES}.")
    signals = arguments.get("signals")
    if signals is not None and (
        not isinstance(signals, list) or not all(isinstance(s, str) and s.strip() for s in signals)
    ):
        raise ToolError('`signals` must be a list of names, e.g. ["v(out)", "i(R1)"].')

    # Same steps as POST /api/simulate (app/main.py), stopped like the editor's Stop button
    # when it takes too long.
    cancel = threading.Event()
    timer = threading.Timer(SIMULATION_TIMEOUT_SECONDS, cancel.set)
    timer.daemon = True
    timer.start()
    try:
        result = main.simulate_request(request, cancel)
    finally:
        timer.cancel()
    summary = summarize(result, signals, samples)
    # Only when the engine was really stopped: the timer can also go off just as a simulation
    # ends, and its result is then complete.
    if cancel.is_set() and any(
        e.code == "SIMULATION_FAILED" and e.params.get("variant") == "cancelled"
        for e in result.errors
    ):
        summary["stopped_after_seconds"] = SIMULATION_TIMEOUT_SECONDS
    return summary


def import_asc(arguments: dict[str, Any]) -> dict[str, Any]:
    if ("text" in arguments) == ("path" in arguments):
        raise ToolError("Give either `text` (the .asc content) or `path` (a .asc file).")
    title = arguments.get("title")
    if "path" in arguments:
        try:
            text = decode(read_file(arguments, (".asc",), MAX_ASC_BYTES))
        except AscFormatError as exc:
            raise ToolError(str(exc)) from exc
        name = Path(str(arguments["path"])).name
        title = title or (name[:-4] if name.lower().endswith(".asc") else name)  # '.ASC' too
    else:
        text = str(arguments["text"])
    result = import_ltspice(AscImportRequest(text=text, title=title))
    file = None
    if result.schematic is not None:
        doc = result.schematic.model_dump(mode="json", by_alias=True, exclude_none=True)
        file = {"format": FILE_FORMAT, "version": FILE_VERSION, "doc": doc}
    return {
        "ok": result.schematic is not None,
        "file": file,
        "analysis": result.analysis.model_dump(mode="json") if result.analysis else None,
        "errors": dump(result.errors),
        "warnings": dump(result.warnings),
    }


# --- Summary of a simulation -------------------------------------------------------------------


def chosen(traces: list[Trace], signals: list[str] | None) -> list[Trace]:
    if signals is None:
        return traces
    wanted = {s.lower() for s in signals}
    return [t for t in traces if t.name.lower() in wanted or (t.net or "").lower() in wanted]


def summarize(result: SimulationResult, signals: list[str] | None, samples: int) -> dict[str, Any]:
    traces = chosen(result.traces, signals)
    unknown: list[str] = []
    if signals is not None:
        found = {t.name.lower() for t in traces} | {(t.net or "").lower() for t in traces}
        unknown = [s for s in signals if s.lower() not in found]
    axis = result.axis.values if result.axis else []
    summary: dict[str, Any] = {
        "ok": not result.errors,
        "analysis": result.analysis,
        "errors": dump(result.errors),
        "warnings": dump(result.warnings),
    }
    if result.axis is not None:
        summary["axis"] = {
            "name": result.axis.name,
            "unit": result.axis.unit,
            "start": axis[0] if axis else None,
            "stop": axis[-1] if axis else None,
            "points": len(axis),
        }
    if result.sweep is not None:
        # One summary per value; the top-level traces are only the first value's again.
        summary["sweep"] = result.sweep.model_dump(mode="json", exclude_none=True)
        summary["steps"] = [summarize_step(step, result.analysis, signals, samples)
                            for step in result.steps]  # fmt: skip
        summary["traces"] = []
    else:
        summary["traces"] = [summarize_trace(t, result.analysis, axis, samples) for t in traces]
    if result.transfer is not None:
        summary["transfer"] = finite(result.transfer.model_dump(mode="json"))
    if result.noise is not None:
        summary["noise"] = noise_summary(result, samples)
    if unknown:
        summary["unknown_signals"] = unknown
        summary["available_signals"] = [t.name for t in result.traces]
    return summary


def summarize_step(
    step: StepResult, analysis: str, signals: list[str] | None, samples: int
) -> dict[str, Any]:
    axis = step.axis.values if step.axis else []
    traces = chosen(step.traces, signals)
    return {
        "value": step.value,
        "traces": [summarize_trace(t, analysis, axis, samples) for t in traces],
    }


def noise_summary(result: SimulationResult, samples: int) -> dict[str, Any]:
    """The totals and a few points of both spectra: [frequency, output, input]."""
    assert result.noise is not None
    noise = result.noise
    freqs = result.axis.values if result.axis else []
    count = min(len(freqs), len(noise.output_spectrum), len(noise.input_spectrum))
    summary = noise.model_dump(mode="json", exclude={"output_spectrum", "input_spectrum"})
    summary["output_unit"] = "V/√Hz"  # beside `input_unit` and `input_total_unit`
    summary["output_total_unit"] = "V"
    summary["samples"] = [
        [freqs[i], noise.output_spectrum[i], noise.input_spectrum[i]]
        for i in indices(count, samples)
    ]
    summary["samples_columns"] = ["frequency", "output", "input"]
    return finite(summary)


def where(trace: Trace) -> dict[str, Any]:
    info: dict[str, Any] = {"name": trace.name, "kind": trace.kind, "unit": trace.unit}
    for key in ("net", "component_id", "pin"):
        if getattr(trace, key) is not None:
            info[key] = getattr(trace, key)
    return info


def indices(count: int, samples: int) -> list[int]:
    """`samples` indices spread evenly from the first point to the last."""
    if samples == 0 or count == 0:
        return []
    if samples == 1 or count == 1:
        return [count - 1]
    n = min(samples, count)
    return sorted({round(i * (count - 1) / (n - 1)) for i in range(n)})


def summarize_trace(trace: Trace, analysis: str, axis: list[float], samples: int) -> dict[str, Any]:
    info = where(trace)
    values = trace.values
    if not values:
        return info
    if analysis == "op":
        info["value"] = finite(values[0])
        return info
    if analysis == "ac":
        return info | ac_summary(trace, axis, samples)
    # ngspice can give NaN or infinity (a diverging circuit): left out of min / max, and
    # written as None elsewhere, since JSON has neither.
    real = [v for v in values if math.isfinite(v)]
    info |= {
        "min": min(real) if real else None,
        "max": max(real) if real else None,
        "first": finite(values[0]),
        "last": finite(values[-1]),
        "samples": [
            [finite(axis[i]), finite(values[i])]
            for i in indices(len(values), samples)
            if i < len(axis)
        ],
    }
    return info


def ac_summary(trace: Trace, freqs: list[float], samples: int) -> dict[str, Any]:
    """Gain in dB and phase in degrees, the peak and the -3 dB frequency after it."""
    imag = trace.imag or [0.0] * len(trace.values)
    points = [complex(re, im) for re, im in zip(trace.values, imag, strict=False)]
    if not points:  # a trace without values: nothing to summarize
        return {"samples": [], "samples_columns": ["frequency", "gain_db", "phase_deg"]}
    db = [20 * math.log10(abs(p)) if abs(p) > 0 else -math.inf for p in points]
    phase = [math.degrees(cmath.phase(p)) for p in points]
    peak = max(range(len(db)), key=db.__getitem__)
    # A null signal is -inf dB everywhere: no maximum and no -3 dB point to give (review #708).
    has_peak = math.isfinite(db[peak])
    summary: dict[str, Any] = {
        "gain_db_first": db[0],
        "gain_db_last": db[-1],
        "gain_db_max": db[peak],
        "frequency_at_max": freqs[peak] if has_peak and peak < len(freqs) else None,
    }
    target = db[peak] - 3
    for i in range(peak + 1, min(len(db), len(freqs)) if has_peak else 0):
        if db[i] <= target:
            summary["cutoff_3db_after_max"] = crossing(freqs, db, i, target)
            break
    summary["samples"] = [
        [freqs[i], db[i], phase[i]] for i in indices(len(points), samples) if i < len(freqs)
    ]
    summary["samples_columns"] = ["frequency", "gain_db", "phase_deg"]
    return {k: finite(v) for k, v in summary.items()}


def crossing(freqs: list[float], db: list[float], i: int, target: float) -> float:
    """Where the gain reaches `target` between points i-1 and i: linear in dB and log(f)."""
    f0, f1, g0, g1 = freqs[i - 1], freqs[i], db[i - 1], db[i]
    if not (math.isfinite(g1) and f0 > 0 and f1 > 0) or g0 == g1:
        return f1
    ratio = (g0 - target) / (g0 - g1)
    return 10 ** (math.log10(f0) + ratio * (math.log10(f1) - math.log10(f0)))


def finite(value: Any) -> Any:
    """JSON has no NaN nor infinity (a gain of 0 is -inf dB): written as None."""
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if isinstance(value, list):
        return [finite(v) for v in value]
    if isinstance(value, dict):
        return {k: finite(v) for k, v in value.items()}
    return value


# --- Resources --------------------------------------------------------------------------------


def fixture_text(directory: Path) -> str:
    """One example: its schematic (as a file the editor opens) and its analysis."""
    schematic = json.loads((directory / "schematic.json").read_text("utf-8"))
    example: dict[str, Any] = {
        "file": {"format": FILE_FORMAT, "version": FILE_VERSION, "doc": schematic},
    }
    analysis = directory / "analysis.json"
    if analysis.is_file():
        example["analysis"] = json.loads(analysis.read_text("utf-8"))
    return json.dumps(example, ensure_ascii=False, indent=2)


def resources() -> list[Resource]:
    found: list[Resource] = []
    if FORMAT_SPEC.is_file():
        found.append(
            Resource(
                uri="psice://docs/format-schema",
                name="Format des schémas Psice",
                description="The .psice format, its translation into a netlist and the "
                "error codes (docs/format-schema.md, in French).",
                mime_type="text/markdown",
                read=lambda: FORMAT_SPEC.read_text("utf-8"),
            )
        )
    if FIXTURES_DIR.is_dir():
        for directory in sorted(FIXTURES_DIR.iterdir()):
            if (directory / "schematic.json").is_file():
                found.append(
                    Resource(
                        uri=f"psice://fixtures/{directory.name}",
                        name=f"Exemple : {directory.name}",
                        description="A reference circuit of the project, with its analysis.",
                        mime_type="application/json",
                        read=lambda d=directory: fixture_text(d),
                    )
                )
    return found


# --- The server -------------------------------------------------------------------------------


def create_server() -> Server:
    server = Server(name="psice", version="0.1.0", instructions=INSTRUCTIONS)
    server.add_tool(
        Tool(
            name="list_components",
            title="Composants de Psice",
            description="The component library: each type with its label, SPICE prefix, pins "
            "(name and position in grid units at rotation 0) and parameters (default value, "
            "unit, allowed choices such as the models).",
            input_schema={"type": "object", "properties": {}, "additionalProperties": False},
            handler=list_components,
        )
    )
    server.add_tool(
        Tool(
            name="build_netlist",
            title="Vérifier un schéma et voir sa netlist",
            description="Check a schematic and translate it into a SPICE netlist, without "
            "simulating. Returns the netlist and the errors / warnings (French messages, with "
            "the components they concern).",
            input_schema={
                "type": "object",
                "properties": {**SCHEMATIC_ARGS, "analysis": ANALYSIS_ARG},
                "required": ["analysis"],
            },
            handler=build_netlist,
        )
    )
    server.add_tool(
        Tool(
            name="simulate",
            title="Simuler un schéma",
            description="Simulate a schematic with ngspice. Returns, for each voltage and "
            "current, a short summary: the value (.op); min, max, first, last and a few "
            "samples [x, value] (.tran, .dc); gain in dB, phase, peak and -3 dB frequency "
            "(.ac); gain and resistances (.tf); total noise and a few points of the spectra "
            "(.noise). With `step`, one summary per value. Errors in the circuit come back in "
            "`errors`.",
            input_schema={
                "type": "object",
                "properties": {
                    **SCHEMATIC_ARGS,
                    "analysis": ANALYSIS_ARG,
                    "step": {
                        "type": "object",
                        "description": "Optional: run the analysis once per value of a "
                        "component or of the temperature (see the server instructions).",
                    },
                    "signals": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": 'Only these curves, e.g. ["v(out)", "i(R1)"] or a net '
                        "name. Default: all.",
                    },
                    "samples": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": MAX_SAMPLES,
                        "default": DEFAULT_SAMPLES,
                        "description": "Points given per curve, spread over the axis.",
                    },
                },
                "required": ["analysis"],
            },
            handler=simulate,
        )
    )
    server.add_tool(
        Tool(
            name="import_asc",
            title="Importer un schéma LTspice",
            description="Convert an LTspice .asc schematic into a Psice schematic. Returns "
            "`file` (save it as a .psice file to open it in Psice), the first analysis "
            "of the .asc if any, and what was left out or changed (`warnings`).",
            input_schema={
                "type": "object",
                "properties": {
                    "text": {"type": "string", "description": "The content of the .asc file."},
                    "path": {"type": "string", "description": "Instead of `text`: a .asc path."},
                    "title": {"type": "string", "description": "Title of the schematic."},
                },
            },
            handler=import_asc,
        )
    )
    for resource in resources():
        server.add_resource(resource)
    return server
