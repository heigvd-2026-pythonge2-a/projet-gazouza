"""Unit and E2E tests for the parametric sweep engine (`app.engines.sweep`)."""

import threading
import time
from unittest.mock import patch

import pytest

from app.engines import NgspiceNotFoundError, locate_ngspice
from app.engines.runner import UnsafeNetlistError
from app.engines.sweep import (
    MAX_SWEEP_STEPS,
    StepRunResult,
    StepSweepConfig,
    StepSweepResult,
    apply_step_value_to_netlist,
    generate_decade_sweep,
    generate_linear_sweep,
    generate_octave_sweep,
    run_parameter_sweep,
)
from app.models import (
    AcAnalysis,
    DcAnalysis,
    Diagnostic,
    NetlistResult,
    OpAnalysis,
    SimulationProgress,
    SimulationResult,
    Trace,
    TranAnalysis,
)


def _has_ngspice() -> bool:
    try:
        locate_ngspice()
    except NgspiceNotFoundError:
        return False
    return True


def _make_divider_netlist() -> NetlistResult:
    netlist = "\n".join(
        [
            "* Voltage divider",
            "V1 in 0 DC 10",
            "R1 in out 1k",
            "R2 out 0 1k",
            ".end",
            "",
        ]
    )
    return NetlistResult(
        netlist=netlist,
        nets={"0": ["w0"], "in": ["w1"], "out": ["w2"]},
        components={"V1": "comp_v1", "R1": "comp_r1", "R2": "comp_r2"},
    )


# ---------------------------------------------------------------------------
# Pure sweep value generators
# ---------------------------------------------------------------------------


def test_generate_linear_sweep_ascending_and_descending() -> None:
    asc = generate_linear_sweep(0.0, 0.3, 0.1)
    assert asc == (0.0, 0.1, 0.2, 0.3)

    desc = generate_linear_sweep(5.0, 1.0, 2.0)
    assert desc == (5.0, 3.0, 1.0)

    single = generate_linear_sweep(2.5, 2.5, 1.0)
    assert single == (2.5,)


def test_generate_linear_sweep_validation_and_max_steps() -> None:
    with pytest.raises(ValueError, match="finis"):
        generate_linear_sweep(float("nan"), 10.0, 1.0)
    with pytest.raises(ValueError, match="strictement positif"):
        generate_linear_sweep(0.0, 10.0, 0.0)
    with pytest.raises(ValueError, match="strictement positif"):
        generate_linear_sweep(0.0, 10.0, -1.0)
    with pytest.raises(ValueError, match="limite"):
        generate_linear_sweep(0.0, 10.0, 1.0, max_steps=10)
    with pytest.raises(ValueError, match="maximal"):
        generate_linear_sweep(0.0, 1.0, 0.5, max_steps=0)


def test_generate_decade_sweep() -> None:
    vals = generate_decade_sweep(1.0, 1000.0, 1)
    assert vals == (1.0, 10.0, 100.0, 1000.0)

    vals_2 = generate_decade_sweep(10.0, 100.0, 2)
    assert len(vals_2) == 3
    assert vals_2[0] == 10.0
    assert vals_2[2] == 100.0
    assert vals_2[1] == pytest.approx(31.6227766017, rel=1e-6)


def test_generate_decade_sweep_validation() -> None:
    with pytest.raises(ValueError):
        generate_decade_sweep(0.0, 100.0, 2)
    with pytest.raises(ValueError):
        generate_decade_sweep(100.0, 10.0, 2)
    with pytest.raises(ValueError):
        generate_decade_sweep(1.0, 100.0, 0)
    with pytest.raises(ValueError, match="limite"):
        generate_decade_sweep(1.0, 1000.0, 1, max_steps=3)


def test_generate_octave_sweep() -> None:
    vals = generate_octave_sweep(1.0, 8.0, 1)
    assert vals == (1.0, 2.0, 4.0, 8.0)

    vals_2 = generate_octave_sweep(1.0, 4.0, 2)
    assert len(vals_2) == 5
    assert vals_2[0] == 1.0
    assert vals_2[2] == 2.0
    assert vals_2[4] == 4.0


def test_generate_octave_sweep_validation() -> None:
    with pytest.raises(ValueError):
        generate_octave_sweep(-1.0, 8.0, 1)
    with pytest.raises(ValueError):
        generate_octave_sweep(8.0, 8.0, 1)
    with pytest.raises(ValueError):
        generate_octave_sweep(1.0, 8.0, -2)
    with pytest.raises(ValueError, match="limite"):
        generate_octave_sweep(1.0, 8.0, 1, max_steps=2)


# ---------------------------------------------------------------------------
# Netlist rewriting (apply_step_value_to_netlist)
# ---------------------------------------------------------------------------


def test_apply_component_rcl_preserves_trailing_tokens_and_subckt() -> None:
    netlist = "\n".join(
        [
            "My Title",
            ".subckt MYMOD a b",
            "R1 a b 999",
            ".ends MYMOD",
            "V1 in 0 DC 5",
            "R1 in out 1k IC=0",
            "C1 out 0 10u IC=1",
            ".end",
            "",
        ]
    )
    nl = NetlistResult(
        netlist=netlist,
        nets={"0": ["w0"], "in": ["w1"], "out": ["w2"]},
        components={"V1": "id_v1", "R1": "id_r1", "C1": "id_c1"},
        warnings=[Diagnostic(code="MILLI_SUFFIX", message="Attention suffixe")],
    )
    cfg = StepSweepConfig(target_kind="component", target="id_r1", values=(2000.0,))
    updated = apply_step_value_to_netlist(nl, cfg, 2000.0)

    lines = updated.netlist.splitlines()
    assert lines[0] == "My Title"
    assert "R1 a b 999" in lines  # inside .subckt untouched
    assert "R1 in out 2000 IC=0" in lines
    assert "C1 out 0 10u IC=1" in lines
    assert lines[-1] == ".end"
    assert updated.warnings == nl.warnings
    assert updated.components == nl.components


def test_apply_component_voltage_source_dc_and_plain() -> None:
    nl_dc = NetlistResult(
        netlist="* Title\nV1 in 0 DC 5 AC 1\nR1 in 0 1k\n.end\n",
        components={"V1": "v_in", "R1": "r_1"},
    )
    cfg = StepSweepConfig(target_kind="component", target="v1", values=(12.0,))
    res_dc = apply_step_value_to_netlist(nl_dc, cfg, 12.0)
    assert "V1 in 0 DC 12 AC 1" in res_dc.netlist

    nl_plain = NetlistResult(
        netlist="* Title\nV1 in 0 5\nR1 in 0 1k\n.end\n",
        components={"V1": "v_in", "R1": "r_1"},
    )
    res_plain = apply_step_value_to_netlist(nl_plain, cfg, 9.5)
    assert "V1 in 0 9.5" in res_plain.netlist


def test_apply_param_replace_and_insert() -> None:
    nl_existing = NetlistResult(
        netlist="* Title\n.param RVAL = {1k*2} cval=10n\nV1 in 0 DC 5\nR1 in 0 {RVAL}\n.end\n",
        components={"V1": "V1", "R1": "R1"},
    )
    cfg = StepSweepConfig(target_kind="param", target="rval", values=(4700.0,))
    res_replace = apply_step_value_to_netlist(nl_existing, cfg, 4700.0)
    assert ".param rval=4700 cval=10n" in res_replace.netlist

    nl_insert = NetlistResult(
        netlist="* Title\nV1 in 0 DC 5\nR1 in 0 {rval}\n.end\n",
        components={"V1": "V1", "R1": "R1"},
    )
    res_insert = apply_step_value_to_netlist(nl_insert, cfg, 3300.0)
    lines = res_insert.netlist.splitlines()
    assert lines.index(".param rval=3300") < lines.index(".end")

    nl_no_end = NetlistResult(
        netlist="* Title\nV1 in 0 DC 5\nR1 in 0 {rval}\n",
        components={"V1": "V1", "R1": "R1"},
    )
    res_no_end = apply_step_value_to_netlist(nl_no_end, cfg, 1500.0)
    assert res_no_end.netlist.splitlines()[-1] == ".param rval=1500"


def test_apply_temp_replace_and_insert() -> None:
    nl = NetlistResult(
        netlist="* Title\n.subckt S a b\n.temp 10\nR1 a b 1k\n.ends S\n.temp 27\nR1 1 0 1k\n.end\n",
        components={"R1": "R1"},
    )
    cfg = StepSweepConfig(target_kind="temp", target="temp", values=(75.0,))
    res = apply_step_value_to_netlist(nl, cfg, 75.0)
    lines = res.netlist.splitlines()
    assert ".temp 10" in lines  # subckt preserved
    assert ".temp 75" in lines
    assert ".temp 27" not in lines


def test_apply_step_value_errors() -> None:
    nl = NetlistResult(
        netlist="* Title\nV1 in 0 SIN(0 5 1k)\nD1 in 0 DMOD\n.end\n",
        components={"V1": "V1", "D1": "D1"},
    )
    with pytest.raises(ValueError, match="introuvable"):
        apply_step_value_to_netlist(
            nl, StepSweepConfig(target_kind="component", target="R99", values=(1.0,)), 1.0
        )
    with pytest.raises(ValueError, match="pris en charge"):
        apply_step_value_to_netlist(
            nl, StepSweepConfig(target_kind="component", target="D1", values=(1.0,)), 1.0
        )
    with pytest.raises(ValueError, match="DC"):
        apply_step_value_to_netlist(
            nl, StepSweepConfig(target_kind="component", target="V1", values=(1.0,)), 1.0
        )
    with pytest.raises(ValueError, match="invalide"):
        apply_step_value_to_netlist(
            nl, StepSweepConfig(target_kind="param", target="bad name", values=(1.0,)), 1.0
        )
    with pytest.raises(ValueError, match="fini"):
        apply_step_value_to_netlist(
            nl, StepSweepConfig(target_kind="temp", target="temp", values=(1.0,)), float("inf")
        )
    with pytest.raises(ValueError, match="zéro absolu"):
        apply_step_value_to_netlist(
            nl, StepSweepConfig(target_kind="temp", target="temp", values=(-300.0,)), -300.0
        )
    unsafe_nl = NetlistResult(netlist="* Title\n.control\nrun\n.endc\n.end\n")
    with pytest.raises(UnsafeNetlistError):
        apply_step_value_to_netlist(
            unsafe_nl, StepSweepConfig(target_kind="temp", target="temp", values=(25.0,)), 25.0
        )


# ---------------------------------------------------------------------------
# Sweep runner: validation, cancellation, mocked parallel execution
# ---------------------------------------------------------------------------


def test_run_parameter_sweep_validation_and_netlist_errors() -> None:
    err_nl = NetlistResult(
        netlist="",
        errors=[Diagnostic(code="NO_GROUND", message="Pas de masse")],
    )
    cfg = StepSweepConfig(target_kind="component", target="R1", values=(1000.0,))
    res = run_parameter_sweep(err_nl, OpAnalysis(), cfg)
    assert res.errors == err_nl.errors
    assert res.steps == []

    nl = _make_divider_netlist()
    empty_cfg = StepSweepConfig(target_kind="component", target="R1", values=())
    res_empty = run_parameter_sweep(nl, OpAnalysis(), empty_cfg)
    assert res_empty.errors
    assert res_empty.errors[0].params == {"variant": "empty_sweep_values"}

    too_many = StepSweepConfig(
        target_kind="component",
        target="R1",
        values=tuple(float(i) for i in range(1, MAX_SWEEP_STEPS + 2)),
    )
    res_too_many = run_parameter_sweep(nl, OpAnalysis(), too_many)
    assert res_too_many.errors
    assert res_too_many.errors[0].params == {
        "variant": "too_many_steps",
        "count": MAX_SWEEP_STEPS + 1,
        "max_steps": MAX_SWEEP_STEPS,
    }

    missing_comp = StepSweepConfig(target_kind="component", target="R99", values=(100.0,))
    with patch("app.engines.sweep.run_simulation") as mock_sim:
        res_missing = run_parameter_sweep(nl, OpAnalysis(), missing_comp)
    assert res_missing.errors
    assert res_missing.errors[0].params["variant"] == "invalid_sweep_config"
    mock_sim.assert_not_called()


def test_run_parameter_sweep_cancellation() -> None:
    nl = _make_divider_netlist()
    cfg = StepSweepConfig(target_kind="component", target="R1", values=(1000.0, 2000.0, 3000.0))

    pre_cancelled = threading.Event()
    pre_cancelled.set()
    with patch("app.engines.sweep.run_simulation") as mock_sim:
        res_pre = run_parameter_sweep(nl, OpAnalysis(), cfg, cancel_event=pre_cancelled)
    assert res_pre.errors
    assert res_pre.errors[0].params == {"variant": "cancelled"}
    assert res_pre.steps == []
    mock_sim.assert_not_called()

    mid_cancel = threading.Event()

    def _fake_sim(
        step_nl: NetlistResult, analysis: OpAnalysis, **kwargs: object
    ) -> SimulationResult:
        mid_cancel.set()
        return SimulationResult(analysis="op")

    with patch("app.engines.sweep.run_simulation", side_effect=_fake_sim) as mock_sim:
        res_mid = run_parameter_sweep(nl, OpAnalysis(), cfg, cancel_event=mid_cancel)
    assert mock_sim.call_count == 1
    assert len(res_mid.steps) == 1
    assert res_mid.errors


def test_run_parameter_sweep_parallel_preserves_order() -> None:
    nl = _make_divider_netlist()
    values = (100.0, 200.0, 300.0, 400.0)
    cfg = StepSweepConfig(target_kind="component", target="R1", values=values, unit="Ohm")

    def _fake_sim(
        step_nl: NetlistResult, analysis: OpAnalysis, **kwargs: object
    ) -> SimulationResult:
        # Reverse sleep so faster tasks finish out of order.
        for line in step_nl.netlist.splitlines():
            if line.startswith("R1 "):
                r_val = float(line.split()[3])
                time.sleep((500.0 - r_val) * 0.0001)
                return SimulationResult(
                    analysis="op",
                    traces=[
                        Trace(
                            name="v(out)",
                            kind="voltage",
                            unit="V",
                            net="out",
                            values=[10.0 * 1000.0 / (r_val + 1000.0)],
                        )
                    ],
                )
        raise AssertionError("R1 line missing")

    with patch("app.engines.sweep.run_simulation", side_effect=_fake_sim):
        res: StepSweepResult = run_parameter_sweep(nl, OpAnalysis(), cfg, max_workers=3)

    assert not res.errors
    assert res.values == list(values)
    assert [s.step_index for s in res.steps] == [0, 1, 2, 3]
    assert [s.value for s in res.steps] == list(values)
    for step in res.steps:
        assert isinstance(step, StepRunResult)
        expected_v = 10.0 * 1000.0 / (step.value + 1000.0)
        v_out = next(t for t in step.result.traces if t.net == "out").values[0]
        assert v_out == pytest.approx(expected_v, rel=1e-6)


# ---------------------------------------------------------------------------
# E2E tests with real ngspice
# ---------------------------------------------------------------------------


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_e2e_r_sweep_op() -> None:
    nl = _make_divider_netlist()
    cfg = StepSweepConfig(
        target_kind="component",
        target="R2",
        values=generate_linear_sweep(1000.0, 3000.0, 1000.0),
        unit="Ohm",
    )
    res = run_parameter_sweep(nl, OpAnalysis(), cfg)
    assert not res.errors
    assert len(res.steps) == 3
    for step in res.steps:
        assert not step.result.errors
        v_out = next(t for t in step.result.traces if t.net == "out").values[0]
        expected = 10.0 * step.value / (1000.0 + step.value)
        assert v_out == pytest.approx(expected, rel=1e-3)


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_e2e_r_sweep_ac() -> None:
    netlist = "\n".join(
        [
            "* RC low-pass filter",
            "V1 in 0 DC 0 AC 1",
            "R1 in out 1k",
            "C1 out 0 1u",
            ".end",
            "",
        ]
    )
    nl = NetlistResult(
        netlist=netlist,
        nets={"0": ["w0"], "in": ["w1"], "out": ["w2"]},
        components={"V1": "V1", "R1": "R1", "C1": "C1"},
    )
    cfg = StepSweepConfig(
        target_kind="component", target="R1", values=(1000.0, 10000.0), unit="Ohm"
    )
    analysis = AcAnalysis(
        input_source_id="V1",
        start_frequency=10.0,
        stop_frequency=1000.0,
        points_per_decade=5,
    )
    res = run_parameter_sweep(nl, analysis, cfg)
    assert not res.errors
    assert len(res.steps) == 2

    mags_at_end: list[float] = []
    for step in res.steps:
        assert not step.result.errors
        trace = next(t for t in step.result.traces if t.net == "out")
        assert trace.imag is not None
        mag = abs(complex(trace.values[-1], trace.imag[-1]))
        mags_at_end.append(mag)
    # Larger R -> lower cutoff frequency -> lower magnitude at 1 kHz.
    assert mags_at_end[1] < mags_at_end[0]


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_e2e_param_sweep_op() -> None:
    netlist = "\n".join(
        [
            "* Param divider",
            ".param rbot=1k",
            "V1 in 0 DC 10",
            "R1 in out 1k",
            "R2 out 0 {rbot}",
            ".end",
            "",
        ]
    )
    nl = NetlistResult(
        netlist=netlist,
        nets={"0": ["w0"], "in": ["w1"], "out": ["w2"]},
        components={"V1": "V1", "R1": "R1", "R2": "R2"},
    )
    cfg = StepSweepConfig(target_kind="param", target="rbot", values=(1000.0, 9000.0))
    res = run_parameter_sweep(nl, OpAnalysis(), cfg)
    assert not res.errors
    assert len(res.steps) == 2
    v0 = next(t for t in res.steps[0].result.traces if t.net == "out").values[0]
    v1 = next(t for t in res.steps[1].result.traces if t.net == "out").values[0]
    assert v0 == pytest.approx(5.0, rel=1e-3)
    assert v1 == pytest.approx(9.0, rel=1e-3)


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_e2e_temp_sweep_op() -> None:
    netlist = "\n".join(
        [
            "* Diode temperature sweep",
            "V1 in 0 DC 5",
            "R1 in out 1k",
            "D1 out 0 DMOD",
            ".model DMOD D(IS=1e-14 N=1)",
            ".end",
            "",
        ]
    )
    nl = NetlistResult(
        netlist=netlist,
        nets={"0": ["w0"], "in": ["w1"], "out": ["w2"]},
        components={"V1": "V1", "R1": "R1", "D1": "D1"},
    )
    cfg = StepSweepConfig(target_kind="temp", target="temp", values=(0.0, 27.0, 100.0), unit="C")
    res = run_parameter_sweep(nl, OpAnalysis(), cfg)
    assert not res.errors
    assert len(res.steps) == 3
    vf = [next(t for t in s.result.traces if t.net == "out").values[0] for s in res.steps]
    # Diode forward voltage has a negative temperature coefficient (~ -2 mV/K).
    assert vf[0] > vf[1] > vf[2]


def test_run_parameter_sweep_sequential_progress_tran_and_op() -> None:
    nl = _make_divider_netlist()
    cfg = StepSweepConfig(target_kind="component", target="R1", values=(1000.0, 2000.0), unit="Ω")

    def _fake_tran(
        _nl: NetlistResult,
        _analysis: object,
        **_kwargs: object,
    ) -> SimulationResult:
        cb = _kwargs.get("on_progress")
        assert callable(cb)
        cb(SimulationProgress(fraction=0.5, value=5e-4, target=1e-3, unit="s"))
        return SimulationResult(analysis="tran", traces=[])

    reported_tran: list[SimulationProgress] = []
    with patch("app.engines.sweep.run_simulation", side_effect=_fake_tran):
        res_tran = run_parameter_sweep(
            nl, TranAnalysis(stop_time=1e-3), cfg, on_progress=reported_tran.append
        )
    assert not res_tran.errors
    assert [(p.step, p.step_count, p.fraction) for p in reported_tran] == [
        (1, 2, pytest.approx(0.0)),
        (1, 2, pytest.approx(0.25)),
        (1, 2, pytest.approx(0.5)),
        (2, 2, pytest.approx(0.5)),
        (2, 2, pytest.approx(0.75)),
        (2, 2, pytest.approx(1.0)),
    ]
    assert reported_tran[1].value == pytest.approx(5e-4)
    assert reported_tran[1].target == pytest.approx(1e-3)
    assert reported_tran[1].unit == "s"

    reported_op: list[SimulationProgress] = []
    with patch(
        "app.engines.sweep.run_simulation",
        return_value=SimulationResult(analysis="op", traces=[]),
    ):
        res_op = run_parameter_sweep(nl, OpAnalysis(), cfg, on_progress=reported_op.append)
    assert not res_op.errors
    assert [(p.step, p.step_count, p.fraction) for p in reported_op] == [
        (1, 2, pytest.approx(0.0)),
        (1, 2, pytest.approx(0.5)),
        (2, 2, pytest.approx(0.5)),
        (2, 2, pytest.approx(1.0)),
    ]


def test_run_parameter_sweep_parallel_and_flaky_progress() -> None:
    nl = _make_divider_netlist()
    cfg = StepSweepConfig(
        target_kind="component", target="R1", values=(1000.0, 2000.0, 3000.0), unit="Ω"
    )

    def _fake_sim(_nl: NetlistResult, _analysis: object, **kwargs: object) -> SimulationResult:
        cb = kwargs.get("on_progress")
        if callable(cb):
            cb(SimulationProgress(fraction=0.5, value=5e-4, target=1e-3, unit="s"))
        return SimulationResult(analysis="tran", traces=[])

    reported: list[SimulationProgress] = []
    with patch("app.engines.sweep.run_simulation", side_effect=_fake_sim):
        res = run_parameter_sweep(
            nl,
            TranAnalysis(stop_time=1e-3),
            cfg,
            max_workers=2,
            on_progress=reported.append,
        )
    assert not res.errors
    assert len(reported) >= 3
    assert all(p.step_count == 3 for p in reported)
    assert reported[-1].fraction == pytest.approx(1.0)
    assert reported[-1].step == 3

    def _flaky_cb(_p: SimulationProgress) -> None:
        raise RuntimeError("boom")

    with patch("app.engines.sweep.run_simulation", side_effect=_fake_sim):
        res_flaky = run_parameter_sweep(
            nl,
            TranAnalysis(stop_time=1e-3),
            cfg,
            on_progress=_flaky_cb,
        )
    assert not res_flaky.errors
    assert len(res_flaky.steps) == 3


def test_run_parameter_sweep_parallel_progress_monotonic_and_serialized() -> None:
    nl = _make_divider_netlist()
    cfg = StepSweepConfig(target_kind="component", target="R1", values=(1000.0, 2000.0), unit="Ω")

    barrier = threading.Barrier(2, timeout=5.0)
    first_completed = threading.Event()
    worker_lock = threading.Lock()
    next_worker_id = 0

    active_callbacks = 0
    concurrent_callback_seen = False
    reported: list[SimulationProgress] = []

    def _on_progress(p: SimulationProgress) -> None:
        nonlocal active_callbacks, concurrent_callback_seen
        if active_callbacks > 0:
            concurrent_callback_seen = True
        active_callbacks += 1
        try:
            time.sleep(0.01)
            reported.append(p)
            if p.fraction is not None and abs(p.fraction - 0.9) < 1e-9:
                first_completed.set()
        finally:
            active_callbacks -= 1

    def _fake_sim(_nl: NetlistResult, _analysis: object, **kwargs: object) -> SimulationResult:
        nonlocal next_worker_id
        with worker_lock:
            worker_id = next_worker_id
            next_worker_id += 1
        cb = kwargs.get("on_progress")
        assert callable(cb)
        cb(SimulationProgress(fraction=0.8, value=8e-4, target=1e-3, unit="s"))
        barrier.wait()
        if worker_id == 1:
            assert first_completed.wait(timeout=5.0)
        return SimulationResult(analysis="tran", traces=[])

    with patch("app.engines.sweep.run_simulation", side_effect=_fake_sim):
        res = run_parameter_sweep(
            nl,
            TranAnalysis(stop_time=1e-3),
            cfg,
            max_workers=2,
            on_progress=_on_progress,
        )

    assert not res.errors
    assert len(res.steps) == 2
    assert not concurrent_callback_seen
    fractions = [p.fraction for p in reported if p.fraction is not None]
    assert len(fractions) == 4
    assert all(b >= a for a, b in zip(fractions, fractions[1:], strict=False))
    assert any(abs(f - 0.9) < 1e-9 for f in fractions)
    assert fractions[-1] == pytest.approx(1.0)


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_e2e_r_sweep_tran() -> None:
    netlist = "\n".join(
        [
            "* RC step response sweep",
            "V1 in 0 PULSE(0 5 0 1u 1u 10m 20m)",
            "R1 in out 1k",
            "C1 out 0 1u",
            ".end",
            "",
        ]
    )
    nl = NetlistResult(
        netlist=netlist,
        nets={"0": ["w0"], "in": ["w1"], "out": ["w2"]},
        components={"V1": "V1", "R1": "R1", "C1": "C1"},
    )
    cfg = StepSweepConfig(
        target_kind="component", target="R1", values=(1000.0, 2200.0, 4700.0), unit="Ω"
    )
    res = run_parameter_sweep(nl, TranAnalysis(stop_time=5e-3), cfg)
    assert not res.errors
    assert [s.value for s in res.steps] == [1000.0, 2200.0, 4700.0]

    # At t = 2 ms, larger R1 means larger RC time constant, so lower capacitor voltage.
    def _v_at_2ms(step_res: StepRunResult) -> float:
        assert step_res.result.axis is not None
        times = step_res.result.axis.values
        v_out = next(t for t in step_res.result.traces if t.net == "out").values
        idx = min(range(len(times)), key=lambda i: abs(times[i] - 2e-3))
        return v_out[idx]

    v_steps = [_v_at_2ms(s) for s in res.steps]
    assert v_steps[0] > v_steps[1] > v_steps[2]


@pytest.mark.ngspice
@pytest.mark.skipif(not _has_ngspice(), reason="ngspice binary not found in backend/vendor/ngspice")
def test_e2e_r_sweep_dc() -> None:
    nl = _make_divider_netlist()
    cfg = StepSweepConfig(target_kind="component", target="R1", values=(1000.0, 3000.0), unit="Ω")
    res = run_parameter_sweep(
        nl, DcAnalysis(source_id="comp_v1", start=0.0, stop=10.0, step=5.0), cfg
    )
    assert not res.errors
    assert len(res.steps) == 2

    v_step0 = next(t for t in res.steps[0].result.traces if t.net == "out").values[-1]
    v_step1 = next(t for t in res.steps[1].result.traces if t.net == "out").values[-1]
    assert v_step0 == pytest.approx(5.0, rel=1e-3)
    assert v_step1 == pytest.approx(2.5, rel=1e-3)
