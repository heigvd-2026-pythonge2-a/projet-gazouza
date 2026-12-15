"""Transfer function (`.tf`, #609): the request's analysis to the engine and back."""

import threading

from app.engines.transfer import TransferFunctionConfig, run_transfer_function
from app.models import Diagnostic, NetlistResult, SimulationResult, TfAnalysis, TransferFunction

GAIN_UNITS = ("V/V", "A/A", "Ω", "S")


def step_refused() -> SimulationResult:
    """A `.tf` with a `.step`: not supported yet (the sweep engine runs .op/.tran/.ac/.dc)."""
    return SimulationResult(
        analysis="tf",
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
    netlist: NetlistResult, analysis: TfAnalysis, cancel: threading.Event
) -> SimulationResult:
    """Run the `.tf` of a checked netlist. Netlist errors come back without starting ngspice."""
    if netlist.errors:
        return SimulationResult(analysis="tf", errors=netlist.errors, warnings=netlist.warnings)
    config = TransferFunctionConfig(
        input_source_id=analysis.input_source_id,
        output_node=analysis.output_net,
        # A reference on the ground is no reference: '0' is not one of the netlist's nets.
        output_ref_node=None if analysis.output_ref_net == "0" else analysis.output_ref_net,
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
