"""Warn before running ngspice about an analysis with many points, never refuse it (#241, #409)."""

import pytest

from app.engines import NgspiceNotFoundError, locate_ngspice, run_simulation
from app.models import AcAnalysis, Analysis, DcAnalysis, OpAnalysis, TranAnalysis
from app.netlist.checks import WARN_POINTS, minimum_points
from app.netlist.generate import generate_netlist
from tests.test_netlist import GROUND, LOOP, RESISTOR, SOURCE, comp, schematic


@pytest.mark.parametrize(
    ("analysis", "points"),
    [
        (TranAnalysis(stop_time=1, max_step=1e-6), 1_000_000),
        (TranAnalysis(stop_time=5e-3), 1000),  # no maximum step: stop_time / 1000
        (TranAnalysis(stop_time=5e-3, points=300_000), 300_000),  # at least N points (#334)
        (TranAnalysis(stop_time=1, points=10, max_step=1e-3), 1000),  # the smaller step
        (DcAnalysis(source_id="c1", start=0, stop=10, step=0.1), 101),
        (AcAnalysis(input_source_id="c1", start_frequency=10, stop_frequency=1e5), 81),
        (OpAnalysis(), 1),
    ],
)
def test_minimum_points(analysis: Analysis, points: float) -> None:
    assert minimum_points(analysis) == pytest.approx(points)


@pytest.mark.parametrize(
    ("analysis", "advice"),
    [
        (TranAnalysis(stop_time=10, max_step=1e-6), "augmente le pas maximal ou réduis la durée"),
        (DcAnalysis(source_id="c1", start=0, stop=10, step=1e-6), "augmente le pas du balayage"),
        (
            AcAnalysis(
                input_source_id="c1",
                start_frequency=1,
                stop_frequency=1e9,
                points_per_decade=100_000,
            ),
            "réduis le nombre de points par décade",
        ),  # fmt: skip
    ],
)
def test_many_points_warn_but_still_run(analysis: Analysis, advice: str) -> None:
    result = generate_netlist(schematic([SOURCE, RESISTOR, GROUND], LOOP), analysis)
    assert result.errors == []
    assert result.netlist != ""  # ngspice is started
    [warning] = [w for w in result.warnings if w.code == "SIMULATION_FAILED"]
    assert advice in warning.message
    assert "produira au moins" in warning.message
    assert "elle peut être lente" in warning.message


def test_just_under_the_threshold_does_not_warn() -> None:
    analysis = TranAnalysis(stop_time=1, max_step=1 / WARN_POINTS)
    result = generate_netlist(schematic([SOURCE, RESISTOR, GROUND], LOOP), analysis)
    assert result.errors == []
    assert result.warnings == []


def test_many_points_asked_give_a_warning() -> None:
    analysis = TranAnalysis(stop_time=1e-3, points=300_000)
    result = generate_netlist(schematic([SOURCE, RESISTOR, GROUND], LOOP), analysis)
    assert result.errors == []
    assert "au moins 300 000 points" in result.warnings[0].message


def has_ngspice() -> bool:
    try:
        locate_ngspice()
    except NgspiceNotFoundError:
        return False
    return True


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
@pytest.mark.parametrize("points", [50, 500, 2000])
def test_ngspice_gives_at_least_the_points_asked(points: int) -> None:
    sine = comp("c1", "voltage_source", "V1", waveform="sin", offset="0", amplitude="1",
                frequency="1k", sin_delay="0", damping="0", phase="0")  # fmt: skip
    analysis = TranAnalysis(stop_time=2e-3, points=points)
    netlist = generate_netlist(schematic([sine, RESISTOR, GROUND], LOOP), analysis)
    result = run_simulation(netlist, analysis)
    assert result.errors == []
    assert result.axis is not None
    assert points <= len(result.axis.values) < points * 1.5


@pytest.mark.parametrize(
    ("analysis", "advice"),
    [
        # The setting that sets the step is the one to change (#334).
        (TranAnalysis(stop_time=1e-3, points=300_000), "réduis le nombre de points ou la durée"),
        (TranAnalysis(stop_time=1, points=300_000, max_step=1e-3), "réduis le nombre de points"),
        (TranAnalysis(stop_time=1, points=10, max_step=1e-6), "augmente le pas maximal"),
        (TranAnalysis(stop_time=1, points=1_000_000, max_step=1e-6), "réduis le nombre de points"),
    ],
)
def test_tran_advice_names_the_setting_that_sets_the_step(
    analysis: TranAnalysis, advice: str
) -> None:
    result = generate_netlist(schematic([SOURCE, RESISTOR, GROUND], LOOP), analysis)
    assert result.errors == []
    assert advice in result.warnings[0].message
