"""Noise analysis (`.noise`, #610): the request's analysis to the engine and back."""

import threading

from app.engines.noise import NoiseAnalysisConfig, run_noise_analysis
from app.engines.runner import ProgressCallback
from app.models import Diagnostic, NetlistResult, NoiseAnalysis, NoiseSpectrum, SimulationResult
from app.netlist.connectivity import Nodes
from app.netlist.writer import output_nodes


def step_refused(warnings: list[Diagnostic]) -> SimulationResult:
    """A `.noise` with a `.step`: not supported yet (the sweep engine runs .op/.tran/.ac/.dc).
    The circuit's warnings are kept, as `run_step` does."""
    return SimulationResult(
        analysis="noise",
        warnings=warnings,
        errors=[
            Diagnostic(
                code="NOISE_INVALID",
                message="L'analyse de bruit ne se lance pas encore avec un balayage (.step) : "
                "lance-la sans balayage.",
                params={"variant": "step"},
            )
        ],
    )


def run_noise(
    netlist: NetlistResult,
    nodes: Nodes | None,
    analysis: NoiseAnalysis,
    cancel: threading.Event,
    on_progress: ProgressCallback | None = None,
    *,
    stepped: bool = False,
) -> SimulationResult:
    """Run the `.noise` of a checked netlist. The circuit's errors come first (as `run_step`),
    then a `.step` is refused, and only then ngspice starts."""
    if netlist.errors:
        return SimulationResult(analysis="noise", errors=netlist.errors, warnings=netlist.warnings)
    if stepped:
        return step_refused(netlist.warnings)
    assert nodes is not None  # a netlist without errors has its nodes
    # None for a reference on the ground: the engine then writes v(out), not v(out,0).
    output, reference = output_nodes(analysis, nodes.pin_node)
    config = NoiseAnalysisConfig(
        output_node=output,
        output_ref_node=reference,
        input_source_id=analysis.input_source_id,
        start_frequency=analysis.start_frequency,
        stop_frequency=analysis.stop_frequency,
        points_per_decade=analysis.points_per_decade,
    )
    noise = run_noise_analysis(netlist, config, cancel_event=cancel, on_progress=on_progress)
    result = SimulationResult(analysis="noise", errors=noise.errors, warnings=noise.warnings)
    if noise.errors or noise.axis is None:
        if not result.errors:  # ngspice said nothing useful: say it failed, never half a result
            result.errors.append(
                Diagnostic(
                    code="SIMULATION_FAILED",
                    message="ngspice n'a pas donné le bruit.",
                    params={"variant": "noise_missing"},
                )
            )
        return result
    names = {comp_id: name for name, comp_id in netlist.components.items()}
    result.axis = noise.axis
    result.noise = NoiseSpectrum(
        output_spectrum=noise.onoise_spectrum,
        input_spectrum=noise.inoise_spectrum,
        input_unit="A/√Hz" if noise.inoise_unit == "A/√Hz" else "V/√Hz",
        output_total=noise.onoise_total,
        input_total=noise.inoise_total,
        input_total_unit="A" if noise.inoise_total_unit == "A" else "V",
        output=f"v({output})" if reference is None else f"v({output},{reference})",
        input_source=names.get(analysis.input_source_id, ""),
    )
    return result
