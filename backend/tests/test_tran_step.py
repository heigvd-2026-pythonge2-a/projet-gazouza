"""Step of a `.tran` too large for the sources (#350): TRAN_STEP_TOO_LARGE warnings."""

import math

import pytest

from app.models import AcAnalysis, ComponentTarget, Schematic, TranAnalysis
from app.netlist.generate import generate_netlist
from app.netlist.timestep import french_si, tran_step_warnings


def source_circuit(comp_type: str = "voltage_source", **params: str) -> Schematic:
    """Source V1 (or I1) across R1, one side to ground."""
    name = "V1" if comp_type == "voltage_source" else "I1"

    def part(comp_id: str, ctype: str, name: str | None = None, **p: str) -> dict:
        return {"id": comp_id, "type": ctype, "name": name, "position": {"x": 0, "y": 0},
                "params": p}  # fmt: skip

    def wire(wire_id: str, a: tuple[str, str], b: tuple[str, str]) -> dict:
        return {"id": wire_id, "from": {"comp": a[0], "pin": a[1]},
                "to": {"comp": b[0], "pin": b[1]}}  # fmt: skip

    return Schematic.model_validate(
        {
            "version": 2,
            "components": [
                part("s1", comp_type, name, **params),
                part("r1", "resistor", "R1", resistance="1k"),
                part("g", "ground"),
            ],
            "wires": [
                wire("w1", ("s1", "+"), ("r1", "1")),
                wire("w2", ("r1", "2"), ("g", "1")),
                wire("w3", ("s1", "-"), ("g", "1")),
            ],
        }
    )


def sine(frequency: str, delay: str = "0", comp_type: str = "voltage_source") -> Schematic:
    amplitude = {"voltage_source": "1", "current_source": "1m"}[comp_type]
    return source_circuit(
        comp_type, waveform="sin", offset="0", amplitude=amplitude, frequency=frequency,
        sin_delay=delay, damping="0", phase="0",
    )  # fmt: skip


def pulse(width: str, period: str, rise: str = "1n", delay: str = "0") -> Schematic:
    return source_circuit(
        waveform="pulse", v1="0", v2="5", delay=delay, rise=rise, fall=rise, width=width,
        period=period,
    )  # fmt: skip


def codes(schematic: Schematic, analysis: TranAnalysis) -> list[str]:
    return [w.code for w in tran_step_warnings(schematic, analysis)]


def test_sine_too_fast_for_the_step() -> None:
    # 1 kHz over 100 ms with 1000 points: a point every 100 µs, 10 points per period.
    [warning] = tran_step_warnings(sine("1k"), TranAnalysis(stop_time=0.1))
    assert warning.code == "TRAN_STEP_TOO_LARGE"
    assert warning.targets == [ComponentTarget(comp="s1")]
    assert warning.message == (
        "V1 (sinusoïde de 1 kHz) : un point toutes les 100 µs, la courbe sera mal dessinée. "
        "Demande au moins 2 000 points."
    )


def test_sine_with_enough_points() -> None:
    assert codes(sine("1k"), TranAnalysis(stop_time=0.1, points=2000)) == []
    assert codes(sine("1k"), TranAnalysis(stop_time=0.01)) == []  # default: 10 µs
    assert codes(sine("1k"), TranAnalysis(stop_time=0.1, max_step=50e-6)) == []


def test_points_and_max_step_take_the_smaller_step() -> None:
    analysis = TranAnalysis(stop_time=0.1, points=100, max_step=10e-6)
    assert codes(sine("1k"), analysis) == []


def test_current_source_too() -> None:
    schematic = sine("1k", comp_type="current_source")
    [warning] = tran_step_warnings(schematic, TranAnalysis(stop_time=1))
    assert warning.message.startswith("I1 (sinusoïde de 1 kHz) : un point toutes les 1 ms")


def test_many_points_are_asked_without_limit() -> None:
    # 100 kHz over 1 s: 2 000 000 points are needed, and Psice no longer refuses that (#409).
    [warning] = tran_step_warnings(sine("100k"), TranAnalysis(stop_time=1))
    assert warning.message.endswith("Demande au moins 2 000 000 points.")


def test_absurd_number_of_points_is_not_asked() -> None:
    [warning] = tran_step_warnings(sine("100k"), TranAnalysis(stop_time=1e6))
    assert warning.message.endswith("réduis la durée de la simulation.")


@pytest.mark.parametrize(
    ("frequency", "stop_time"), [("1e300", 1e10), ("1e308", 1e300), ("1e308", 1)]
)
def test_extreme_values_do_not_crash(frequency: str, stop_time: float) -> None:
    # The number of points overflows to infinity: a warning, never an HTTP 500 (#359 review).
    result = generate_netlist(sine(frequency), TranAnalysis(stop_time=stop_time))
    [warning] = result.warnings
    assert warning.message.endswith("réduis la durée de la simulation.")


def test_plateau_too_small_to_divide() -> None:
    # 5e-324 s / 10 underflows to 0: no number of points can be given, still no crash.
    [warning] = tran_step_warnings(pulse("5e-324", "0"), TranAnalysis(stop_time=1))
    assert warning.message.endswith("réduis la durée de la simulation.")


def test_negative_edges_do_not_crash() -> None:
    # The low part (period - width - rise - fall) would be infinite: only the high part counts.
    schematic = pulse("1m", "2m", rise="-1e308")
    assert tran_step_warnings(schematic, TranAnalysis(stop_time=0.01)) == []


def test_tiny_plateau_gives_a_readable_message() -> None:
    [warning] = tran_step_warnings(pulse("1e-300", "0"), TranAnalysis(stop_time=1))
    assert warning.message == (
        "V1 (impulsion, durée haute 1e-300 s) : un point toutes les 1 ms, la courbe sera mal "
        "dessinée. Il faudrait un nombre de points démesuré : réduis la durée de la "
        "simulation."
    )


def test_sine_starting_after_the_end() -> None:
    assert codes(sine("1k", delay="2"), TranAnalysis(stop_time=1)) == []


@pytest.mark.parametrize("frequency", ["0", "abc", "-5"])
def test_sine_without_a_usable_frequency(frequency: str) -> None:
    assert codes(sine(frequency), TranAnalysis(stop_time=1)) == []


def test_pulse_with_short_plateaus() -> None:
    # 10 µs high, ~20 µs low, simulated 10 ms with 1000 points: a point every 10 µs.
    [warning] = tran_step_warnings(pulse("10u", "30u"), TranAnalysis(stop_time=0.01))
    assert warning.message == (
        "V1 (impulsion, durée haute 10 µs) : un point toutes les 10 µs, la courbe sera mal "
        "dessinée. Demande au moins 10 000 points."
    )


def test_pulse_low_part_shorter_than_the_high_part() -> None:
    [warning] = tran_step_warnings(pulse("1m", "1.1m"), TranAnalysis(stop_time=0.01))
    assert "durée basse 100 µs" in warning.message


def test_short_edges_do_not_warn() -> None:
    # Default pulse: 1 ns edges, 1 ms high, 2 ms period. ngspice puts a point on each edge.
    assert codes(pulse("1m", "2m", rise="1n"), TranAnalysis(stop_time=0.01)) == []


def test_single_pulse_without_period() -> None:
    assert codes(pulse("1m", "0"), TranAnalysis(stop_time=0.01)) == []
    assert codes(pulse("10u", "0"), TranAnalysis(stop_time=0.01)) == ["TRAN_STEP_TOO_LARGE"]


def test_pulse_starting_after_the_end_or_invalid() -> None:
    assert codes(pulse("10u", "20u", delay="1"), TranAnalysis(stop_time=0.01)) == []
    assert codes(pulse("abc", "20u"), TranAnalysis(stop_time=0.01)) == []
    assert codes(pulse("0", "0"), TranAnalysis(stop_time=0.01)) == []


def test_dc_source_never_warns() -> None:
    schematic = source_circuit(waveform="dc", dc="5")
    assert codes(schematic, TranAnalysis(stop_time=100)) == []


def test_warning_comes_with_the_netlist() -> None:
    result = generate_netlist(sine("10k"), TranAnalysis(stop_time=1))
    assert result.netlist  # a warning: the simulation still runs
    assert [w.code for w in result.warnings] == ["TRAN_STEP_TOO_LARGE"]


def test_no_warning_for_other_analyses() -> None:
    analysis = AcAnalysis(input_source_id="s1", start_frequency=1, stop_frequency=1e6)
    result = generate_netlist(sine("10k"), analysis)
    assert result.warnings == []


def test_no_warning_for_an_infinite_analysis() -> None:
    analysis = TranAnalysis(stop_time=float("inf"))
    result = generate_netlist(sine("10k"), analysis)
    assert "TRAN_STEP_TOO_LARGE" not in [w.code for w in result.warnings]


@pytest.mark.parametrize(
    ("value", "unit", "text"),
    [
        (1e-4, "s", "100 µs"),
        (2500.0, "Hz", "2,5 kHz"),
        (1.0, "s", "1 s"),
        (0.0, "s", "0 s"),
        (999.99, "Hz", "1 kHz"),
        (1e-3, "s", "1 ms"),
        (1e-300, "s", "1e-300 s"),
        (2.5e-15, "s", "2,5e-15 s"),
        (1.5e13, "Hz", "1,5e+13 Hz"),
        (5e11, "Hz", "500 GHz"),
        (math.inf, "s", "inf s"),
    ],
)
def test_french_si(value: float, unit: str, text: str) -> None:
    assert french_si(value, unit) == text


# --- Durations of a pulse -----------------------------------------------------------------------


def pulse_diagnostics(schematic: Schematic, stop_time: float = 0.01) -> list[tuple[str, str]]:
    result = generate_netlist(schematic, TranAnalysis(stop_time=stop_time, points=10_000))
    found = [("error", d) for d in result.errors] + [("warning", d) for d in result.warnings]
    return [(kind, str(d.params.get("variant"))) for kind, d in found if d.code == "BAD_VALUE"]


@pytest.mark.parametrize(
    ("width", "period", "rise"),
    [
        ("1.5m", "1m", "1n"),
        ("1m", "1m", "1n"),
        ("{3*1m}", "2m", "1n"),
        ("1m", "1m", "0"),  # ngspice draws an edge of zero over one step
    ],
)
def test_pulse_longer_than_its_period_is_a_warning(width: str, period: str, rise: str) -> None:
    assert pulse_diagnostics(pulse(width, period, rise)) == [("warning", "pulse_period")]


@pytest.mark.parametrize(
    ("width", "period", "rise"),
    [
        ("0.5m", "1m", "1n"),
        ("0.8m", "1m", "100u"),  # exactly the period
        ("1m", "0", "1n"),  # a single pulse
        ("20m", "20m", "1n"),  # a step: the simulation ends before the period
        ("0", "1m", "0"),
        ("0.99m", "1m", "0"),  # two edges of one step (1 µs) fit
    ],
)
def test_pulse_that_fits_says_nothing(width: str, period: str, rise: str) -> None:
    assert pulse_diagnostics(pulse(width, period, rise)) == []


@pytest.mark.parametrize(("width", "points"), [("0.95m", 100), ("0.5m", 5)])
def test_edges_of_zero_with_a_large_step(width: str, points: int) -> None:
    # Drawn over one step, the edges no longer fit in the period: the step is to blame.
    analysis = TranAnalysis(stop_time=0.005, points=points)
    result = generate_netlist(pulse(width, "1m", rise="0"), analysis)
    assert [w.code for w in result.warnings] == ["TRAN_STEP_TOO_LARGE"]


def test_pulse_period_message() -> None:
    result = generate_netlist(pulse("1.4m", "1m", rise="50u"), TranAnalysis(stop_time=0.01))
    (warning,) = [w for w in result.warnings if w.code == "BAD_VALUE"]
    assert warning.message == (
        "V1 : l'impulsion (montée, durée haute et descente : 1,5 ms) est plus longue que sa "
        "période (1 ms), elle est coupée avant d'être redescendue. Augmente la période, ou écris "
        "0 pour une seule impulsion."
    )
    assert warning.params == {
        "variant": "pulse_period", "comp": "V1", "duration": pytest.approx(0.0015),
        "period": 0.001,
    }  # fmt: skip


@pytest.mark.parametrize(
    "schematic",
    [
        pulse("0.5m", "1m", delay="-0.25m"),
        sine("1k", delay="-0.25m"),
        source_circuit(
            waveform="sin", offset="0", amplitude="1", frequency="1k", sin_delay="0",
            damping="-200", phase="0",
        ),
    ],
    ids=["delay", "sin_delay", "damping"],
)  # fmt: skip
def test_a_negative_delay_or_damping_is_fine(schematic: Schematic) -> None:
    # ngspice draws the curve ahead by that time, or growing: nothing to report.
    result = generate_netlist(schematic, TranAnalysis(stop_time=0.01, points=10_000))
    assert (result.errors, result.warnings) == ([], [])


@pytest.mark.parametrize(
    ("width", "period", "rise", "count"),
    [("-1m", "2m", "1n", 1), ("1m", "-2m", "1n", 1), ("1m", "2m", "{0-1u}", 2)],
)
def test_negative_duration_of_a_pulse_is_an_error(
    width: str, period: str, rise: str, count: int
) -> None:
    assert pulse_diagnostics(pulse(width, period, rise)) == [("error", "negative")] * count
