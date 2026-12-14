"""Netlist correctness found by the S11-12 backend audit (#697): names ngspice reserves, PWL
times equal once written, an AC range written backwards, a .tran step that rounds to 0."""

import pytest

from app.models import AcAnalysis, OpAnalysis, Schematic, TranAnalysis
from app.netlist.generate import generate_netlist
from app.netlist.pwl import MAX_POINTS, PointsError, parse_points
from tests.test_led_warnings import led_circuit


def with_label(net: str) -> Schematic:
    """The LED circuit of test_led_warnings, its label 'a' renamed."""
    schematic = led_circuit("5", "1k")
    for comp in schematic.components:
        if comp.type == "label":
            comp.params["net"] = net
    return schematic


def errors(schematic: Schematic, analysis=None) -> list[tuple[str, dict]]:  # type: ignore[no-untyped-def]
    result = generate_netlist(schematic, analysis or OpAnalysis())
    return [(e.code, e.params) for e in result.errors]


@pytest.mark.parametrize("net", ["gnd", "GND", "time", "Time"])
def test_reserved_node_names_are_refused(net: str) -> None:
    assert errors(with_label(net)) == [("BAD_LABEL_NAME", {"value": net, "variant": "reserved"})]


@pytest.mark.parametrize("net", ["gnd1", "timer", "masse"])
def test_names_close_to_reserved_ones_are_accepted(net: str) -> None:
    assert errors(with_label(net)) == []


@pytest.mark.parametrize("name", ["V__psice_R1", "R__PSICE_x"])
def test_synthetic_names_are_refused(name: str) -> None:
    schematic = led_circuit("5", "1k")
    comp = next(c for c in schematic.components if c.type == "resistor")
    comp.name = name
    found = errors(schematic)
    assert [code for code, _ in found] == ["BAD_PREFIX"]
    assert found[0][1]["variant"] == "reserved"


# --- PWL -----------------------------------------------------------------------------------


def test_times_equal_once_written_are_refused() -> None:
    with pytest.raises(PointsError) as error:
        parse_points("0 0 1.0000000000001 1 1.0000000000002 2")
    assert error.value.variant == "points_order"


def test_too_many_points_are_refused_before_reading_them() -> None:
    with pytest.raises(PointsError) as error:
        parse_points(" ".join(["x"] * (2 * MAX_POINTS + 1)))  # not even numbers
    assert error.value.variant == "points_too_many"
    assert error.value.params == {"count": MAX_POINTS + 1, "max": MAX_POINTS}


# --- Analyses ------------------------------------------------------------------------------


def source_id(schematic: Schematic) -> str:
    return next(c.id for c in schematic.components if c.type == "voltage_source")


def test_an_ac_range_written_backwards_is_refused() -> None:
    schematic = led_circuit("5", "1k")
    analysis = AcAnalysis(
        input_source_id=source_id(schematic), start_frequency=1e6, stop_frequency=10
    )
    assert errors(schematic, analysis) == [
        ("BAD_VALUE", {"variant": "ac_range", "start": 1e6, "stop": 10.0})
    ]


def test_an_ac_analysis_on_one_frequency_is_accepted() -> None:
    schematic = led_circuit("5", "1k")
    analysis = AcAnalysis(input_source_id=source_id(schematic), start_frequency=1e3,
                          stop_frequency=1e3)  # fmt: skip
    assert errors(schematic, analysis) == []


@pytest.mark.parametrize(
    "analysis",
    [TranAnalysis(stop_time=2e-321), TranAnalysis(stop_time=1e-300, points=10**30)],
)
def test_a_tran_step_that_rounds_to_zero_is_refused(analysis: TranAnalysis) -> None:
    assert errors(led_circuit("5", "1k"), analysis) == [("BAD_VALUE", {"variant": "analysis"})]
