"""Transfer function (`.tf`, #609): the request's analysis to the engine and back."""

import threading

from app.engines.transfer import TransferFunctionConfig, run_transfer_function
from app.models import Diagnostic, NetlistResult, SimulationResult, TfAnalysis, TransferFunction
from app.netlist.connectivity import Nodes
from app.netlist.writer import output_nodes

GAIN_UNITS = ("V/V", "A/A", "Ω", "S")


def step_refused(warnings: list[Diagnostic]) -> SimulationResult:
    """A `.tf` with a `.step`: not supported yet (the sweep engine runs .op/.tran/.ac/.dc). The
    circuit's warnings are kept, as `run_step` does."""
    return SimulationResult(
        analysis="tf",
        warnings=warnings,
        errors=[
            Diagnostic(
                code="TF_INVALID",
                message="La fonction de transfert ne se lance pas encore avec un balayage "
                "(.step) : lance-la sans balayage.",
                params={"variant": "step"},
            )
        ],
    )


def run_tf(
    netlist: NetlistResult,
    nodes: Nodes | None,
    analysis: TfAnalysis,
    cancel: threading.Event,
    *,
    stepped: bool = False,
) -> SimulationResult:
    """Run the `.tf` of a checked netlist. The circuit's errors come first (as `run_step`),
    then a `.step` is refused, and only then ngspice starts."""
    if netlist.errors:
        return SimulationResult(analysis="tf", errors=netlist.errors, warnings=netlist.warnings)
    if stepped:
        return step_refused(netlist.warnings)
    assert nodes is not None  # a netlist without errors has its nodes
    output, ref = (
        output_nodes(analysis, nodes.pin_node) if analysis.output_pin is not None else (None, None)
    )
    config = TransferFunctionConfig(
        input_source_id=analysis.input_source_id,
        output_node=output,
        # None for the ground too: the engine then writes v(out), not v(out,0).
        output_ref_node=ref,
        output_source_id=analysis.output_source_id,
    )
    tf = run_transfer_function(netlist, config, cancel_event=cancel)
    result = SimulationResult(analysis="tf", errors=tf.errors, warnings=tf.warnings)
    values = (tf.gain, tf.input_resistance, tf.output_resistance)
    if tf.errors or any(v is None for v in values) or tf.gain_unit not in GAIN_UNITS:
        if not result.errors:  # ngspice said nothing useful: say it failed, never a half result
            result.errors.append(
                Diagnostic(
                    code="SIMULATION_FAILED",
                    message="ngspice n'a pas donné la fonction de transfert.",
                    params={"variant": "tf_missing"},
                )
            )
        return result
    result.transfer = TransferFunction(
        gain=tf.gain,
        gain_unit=tf.gain_unit,
        input_resistance=tf.input_resistance,
        output_resistance=tf.output_resistance,
        output=tf.output_expr or "",
        input_source=tf.input_source or "",
    )
    return result
