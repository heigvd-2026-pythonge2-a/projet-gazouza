"""Write the SPICE lines: one per component, then the analysis line."""

from app.models import (
    AcAnalysis,
    Analysis,
    Component,
    DcAnalysis,
    NoiseAnalysis,
    OpAnalysis,
    TfAnalysis,
    TranAnalysis,
)
from app.netlist.library import PLACEHOLDER, ComponentType, spice_name
from app.netlist.pwl import format_points, parse_points
from app.netlist.values import format_value


def fill(template: str, values: dict[str, str]) -> str:
    """Replace each {placeholder} of a template by its value."""
    return PLACEHOLDER.sub(lambda match: values[match[1]], template)


def component_line(
    comp: Component,
    ctype: ComponentType,
    pin_node: dict[tuple[str, str], str],
    *,
    ac_input: bool = False,
) -> str:
    """'R1 in out 1k'. `ac_input`: this source is the input of an .ac analysis -> 'AC 1'.

    Security: only checked values reach the line. The parameters come from `used_params`
    (the ones `checks.py` validated, other keys are dropped), and the name and the nodes are
    set last, so a parameter called "name" or "pin:1" cannot replace them.
    """
    assert ctype.spice is not None and comp.name is not None
    params = {p.name: comp.params[p.name].strip() for p in ctype.used_params(comp.params)}
    for param in ctype.used_params(comp.params):
        if param.kind == "points":  # rewritten from the parsed numbers: '0,0 1ms 5V' -> '0 0 1m 5'
            params[param.name] = format_points(parse_points(params[param.name]))
    values = dict(params)
    if ctype.waveforms:
        values["waveform"] = fill(ctype.waveforms[params["waveform"]], params)
    values["name"] = spice_name(comp.name, ctype.prefix)  # "U1" -> "XU1" (#417)
    values.update({f"pin:{pin.name}": pin_node[(comp.id, pin.name)] for pin in ctype.pins})
    line = fill(ctype.spice, values)
    return f"{line} AC 1" if ac_input else line


def tran_max_step(analysis: TranAnalysis) -> float | None:
    """The maximum step of a `.tran`: from `points` (stop_time / points, #334) and `max_step`,
    the smaller one. None when neither is given (ngspice then takes about 1000 points)."""
    steps = [analysis.max_step] if analysis.max_step is not None else []
    if analysis.points is not None:
        steps.append(analysis.recorded_time() / analysis.points)
    return min(steps, default=None)


def analysis_line(analysis: Analysis, names: dict[str, str]) -> str:
    """The analysis directive. `names`: component id -> SPICE name (for the swept source)."""
    if isinstance(analysis, OpAnalysis):
        return ".op"
    if isinstance(analysis, TranAnalysis):
        # .tran tstep tstop [tstart [tmax]]: the 1st argument is the display step, the
        # maximum computation step is the 4th one (decided with Antoine).
        # A start (#654): ngspice still simulates from 0 but keeps only the end.
        stop = format_value(analysis.stop_time)
        start = format_value(analysis.start_time or 0)
        max_step = tran_max_step(analysis)
        if max_step is None:
            line = f".tran {format_value(analysis.recorded_time() / 1000)} {stop}"
            return f"{line} {start}" if analysis.start_time else line
        step = format_value(max_step)
        return f".tran {step} {stop} {start} {step}"
    if isinstance(analysis, AcAnalysis):
        start, stop = format_value(analysis.start_frequency), format_value(analysis.stop_frequency)
        return f".ac dec {analysis.points_per_decade} {start} {stop}"
    if isinstance(analysis, NoiseAnalysis):
        start, stop = format_value(analysis.start_frequency), format_value(analysis.stop_frequency)
        source = names[analysis.input_source_id]
        output = output_voltage(analysis.output_net, analysis.output_ref_net)
        return f".noise {output} {source} dec {analysis.points_per_decade} {start} {stop}"
    if isinstance(analysis, TfAnalysis):
        return f".tf {tf_output(analysis, names)} {names[analysis.input_source_id]}"
    assert isinstance(analysis, DcAnalysis)
    values = (format_value(v) for v in (analysis.start, analysis.stop, analysis.step))
    return f".dc {names[analysis.source_id]} {' '.join(values)}"


def tf_output(analysis: TfAnalysis, names: dict[str, str]) -> str:
    """The output of a `.tf` (#609): 'v(out)', 'v(out,ref)' or 'i(V2)'. A reference on the
    ground ('0') is the same as no reference."""
    if analysis.output_source_id is not None:
        return f"i({names[analysis.output_source_id]})"
    assert analysis.output_net is not None
    return output_voltage(analysis.output_net, analysis.output_ref_net)


def output_voltage(net: str, ref: str | None) -> str:
    """'v(out)' or 'v(out,ref)'. A reference on the ground ('0') is the same as none."""
    return f"v({net})" if ref in (None, "0") else f"v({net},{ref})"
