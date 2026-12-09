"""Unit and ngspice integration tests for #612-.param, #613-K, #614-B, #615-EFGH, #616-PWL."""

import pytest

from app.engines import (
    NgspiceNotFoundError,
    locate_ngspice,
    parse_ngspice_output,
    prepare_netlist,
    run_simulation,
    validate_netlist_safety,
)
from app.engines import runner as runner_module
from app.models.netlist import ComponentTarget, NetlistResult
from app.models.simulation import AcAnalysis, OpAnalysis, TranAnalysis

try:
    locate_ngspice()
    HAS_NGSPICE = True
except NgspiceNotFoundError:
    HAS_NGSPICE = False

skip_without_ngspice = pytest.mark.skipif(not HAS_NGSPICE, reason="ngspice binary not available")


def _trace_by_name(result, name: str):
    for trace in result.traces:
        if trace.name == name:
            return trace
    raise AssertionError(f"Trace {name!r} not found in {[trace.name for trace in result.traces]}")


# ---------------------------------------------------------------------------
# Pure unit tests (no ngspice binary required)
# ---------------------------------------------------------------------------


def test_validate_netlist_safety_allows_param_k_b_efgh_and_pwl() -> None:
    netlist = "\n".join(
        [
            "* new components",
            ".param Rbase=1k",
            "V1 in 0 PWL(0 0 1m 5)",
            "R1 in out {2*Rbase}",
            "L1 p 0 10",
            "L2 s 0 0.1",
            "K1 L1 L2 0.99",
            "B1 b_out 0 V = 2*v(in)",
            "E1 e_out 0 in 0 10",
            "G1 g_out 0 in 0 1m",
            "F1 f_out 0 V1 2",
            "H1 h_out 0 V1 100",
            ".end",
        ]
    )
    validate_netlist_safety(netlist)


def test_prepare_netlist_save_tokens_and_vector_count_for_new_components() -> None:
    netlist_result = NetlistResult(
        netlist="\n".join(
            [
                "* op test",
                "V1 in 0 DC 2",
                "L1 p 0 10",
                "L2 s 0 0.1",
                "K1 L1 L2 0.99",
                "B1 bout 0 V = 2*v(in)",
                "E1 eout 0 in 0 10",
                "G1 gout 0 in 0 1m",
                "F1 fout 0 V1 2",
                "H1 hout 0 V1 100",
                ".end",
            ]
        ),
        nets={"in": ["c1:1"], "bout": ["c4:1"], "eout": ["c5:1"], "0": ["c1:2"]},
        components={
            "V1": "c1",
            "L1": "c2",
            "L2": "c3",
            "K1": "c_k",
            "B1": "c4",
            "E1": "c5",
            "G1": "c6",
            "F1": "c7",
            "H1": "c8",
        },
    )

    # 1 (axis) + 3 non-0 nets + 8 current-bearing components (K1 has no branch current) = 12
    assert runner_module._estimate_saved_vector_count(netlist_result) == 12

    op_prepared = prepare_netlist(netlist_result, OpAnalysis())
    assert "i(e1)" in op_prepared
    assert "i(h1)" in op_prepared
    assert "@b1[i]" in op_prepared
    assert "@g1[i]" in op_prepared
    assert "@f1[i]" in op_prepared
    assert "@k1[i]" not in op_prepared
    assert "i(k1)" not in op_prepared

    ac_prepared, current_aliases, _ = runner_module._prepare_netlist_for_execution(
        netlist_result,
        AcAnalysis(
            input_source_id="c1",
            start_frequency=10.0,
            stop_frequency=100.0,
            points_per_decade=2,
        ),
    )
    assert "V1 in 0 DC 2 AC 1" in ac_prepared
    assert set(current_aliases.values()) == {"B1", "G1", "F1"}
    assert "i(e1)" in ac_prepared
    assert "i(h1)" in ac_prepared


def test_prepare_netlist_appends_ac_excitation_to_pwl_source() -> None:
    netlist_result = NetlistResult(
        netlist="* pwl ac\nV1 in 0 PWL(0 0 1m 5)\nR1 in 0 1k\n.end\n",
        nets={"in": ["c1:1"], "0": ["c1:2"]},
        components={"V1": "c1", "R1": "c2"},
    )
    prepared = prepare_netlist(
        netlist_result,
        AcAnalysis(
            input_source_id="c1",
            start_frequency=10.0,
            stop_frequency=100.0,
            points_per_decade=2,
        ),
    )
    assert "V1 in 0 PWL(0 0 1m 5) AC 1" in prepared


def test_parse_ngspice_output_maps_new_component_currents() -> None:
    raw_ascii = "\n".join(
        [
            "Title: * new components",
            "Date: Wed Dec  9 18:00:00  2026",
            "Plotname: Operating Point",
            "Flags: real",
            "No. Variables: 6",
            "No. Points: 1",
            "Variables:",
            "\t0\tv(out)\tvoltage",
            "\t1\ti(@b1[i])\tcurrent",
            "\t2\ti(e1)\tcurrent",
            "\t3\ti(@g1[i])\tcurrent",
            "\t4\ti(@f1[i])\tcurrent",
            "\t5\ti(h1)\tcurrent",
            "Values:",
            " 0\t4.0",
            "\t-0.004",
            "\t-0.001",
            "\t0.002",
            "\t0.003",
            "\t-0.005",
        ]
    )
    netlist_result = NetlistResult(
        netlist="* dummy\n.end\n",
        nets={"out": ["c1:1"], "0": ["c1:2"]},
        components={
            "B1": "comp_b",
            "E1": "comp_e",
            "G1": "comp_g",
            "F1": "comp_f",
            "H1": "comp_h",
        },
    )
    res = parse_ngspice_output(raw_ascii, netlist_result, OpAnalysis())
    assert not res.errors
    assert _trace_by_name(res, "i(B1)").component_id == "comp_b"
    assert _trace_by_name(res, "i(B1)").values == [-0.004]
    assert _trace_by_name(res, "i(E1)").component_id == "comp_e"
    assert _trace_by_name(res, "i(G1)").component_id == "comp_g"
    assert _trace_by_name(res, "i(F1)").component_id == "comp_f"
    assert _trace_by_name(res, "i(H1)").component_id == "comp_h"


def test_diagnostics_for_param_b_k_pwl_and_controlled_loop() -> None:
    netlist_result = NetlistResult(
        netlist="* diag\nV1 in 0 DC 5\nE1 in 0 out 0 2\n.end\n",
        nets={"in": ["c1:1"], "out": ["c2:3"], "0": ["c1:2"]},
        components={"V1": "c1", "E1": "c2", "K1": "c3", "K2": "c4", "K3": "c5"},
    )

    param_diag = runner_module._match_ngspice_diagnostic(
        "",
        "Error in netlist line no. 4:\nUndefined parameter [rbase]\nCannot compute substitute",
        netlist_result,
    )
    assert param_diag is not None
    assert param_diag.code == "SIMULATION_FAILED"
    assert param_diag.params == {"variant": "undefined_parameter", "name": "rbase"}
    assert "Paramètre" in param_diag.message
    assert "rbase" in param_diag.message
    assert "Undefined parameter" not in param_diag.message

    b_diag = runner_module._match_ngspice_diagnostic(
        "",
        "Error: no such function 'unknownfunc' at line 3",
        netlist_result,
    )
    assert b_diag is not None
    assert b_diag.code == "SIMULATION_FAILED"
    assert b_diag.params == {"variant": "unknown_function", "name": "unknownfunc"}
    assert "Fonction" in b_diag.message
    assert "unknownfunc" in b_diag.message
    assert "no such function" not in b_diag.message

    k_diag = runner_module._match_structural_ngspice_diagnostic(
        "",
        "The Inductive System consisting of\n l1 l2\n k1\nis not positive definite\n |k1| > 1\n"
        "Warning: singular matrix: check node l1#branch",
        netlist_result,
    )
    assert k_diag is not None
    assert k_diag.code == "SIMULATION_FAILED"
    assert k_diag.params == {"variant": "non_positive_definite", "name": "K1"}
    assert k_diag.targets == [ComponentTarget(comp="c3")]
    assert "K1" in k_diag.message
    assert "|K|" in k_diag.message

    k3_diag = runner_module._match_structural_ngspice_diagnostic(
        "",
        "The Inductive System consisting of\n l1 l2 l3\n k1 k2 k3\nis not positive definite\n"
        "Warning: singular matrix: check node l1#branch",
        netlist_result,
    )
    assert k3_diag is not None
    assert k3_diag.code == "SIMULATION_FAILED"
    assert k3_diag.params == {"variant": "non_positive_definite", "names": "K1, K2, K3"}
    assert k3_diag.targets == [
        ComponentTarget(comp="c3"),
        ComponentTarget(comp="c4"),
        ComponentTarget(comp="c5"),
    ]
    assert "K1, K2, K3" in k3_diag.message
    assert "matrice" in k3_diag.message
    assert "|K|" not in k3_diag.message

    pwl_diag = runner_module._match_structural_ngspice_diagnostic(
        "",
        "Warning : voltage source v1 has non-increasing PWL time points.",
        netlist_result,
    )
    assert pwl_diag is not None
    assert pwl_diag.code == "SIMULATION_FAILED"
    assert pwl_diag.params.get("variant") == "pwl_non_increasing"
    assert pwl_diag.targets == [ComponentTarget(comp="c1")]
    assert "V1" in pwl_diag.message

    loop_diag = runner_module._match_ngspice_diagnostic(
        "",
        "Warning: singular matrix: check node e1#branch",
        netlist_result,
    )
    assert loop_diag is not None
    assert loop_diag.code == "VOLTAGE_SOURCE_LOOP"
    assert ComponentTarget(comp="c2") in loop_diag.targets


# ---------------------------------------------------------------------------
# End-to-end ngspice tests
# ---------------------------------------------------------------------------


@pytest.mark.ngspice
@skip_without_ngspice
def test_ngspice_param_formulas_and_unknown_param() -> None:
    ok_netlist = NetlistResult(
        netlist="\n".join(
            [
                "* #612 param",
                ".param Rbase=1k",
                "V1 in 0 DC 9",
                "R1 in out {2*Rbase}",
                "R2 out 0 {Rbase}",
                ".end",
            ]
        ),
        nets={"in": ["c1:1"], "out": ["c2:2"], "0": ["c1:2"]},
        components={"V1": "c1", "R1": "c2", "R2": "c3"},
    )
    ok_res = run_simulation(ok_netlist, OpAnalysis())
    assert not ok_res.errors
    assert _trace_by_name(ok_res, "v(out)").values[0] == pytest.approx(3.0, rel=1e-4)

    bad_netlist = NetlistResult(
        netlist="* #612 unknown\nV1 in 0 DC 9\nR1 in out {2*Rbase}\nR2 out 0 1k\n.end\n",
        nets={"in": ["c1:1"], "out": ["c2:2"], "0": ["c1:2"]},
        components={"V1": "c1", "R1": "c2", "R2": "c3"},
    )
    bad_res = run_simulation(bad_netlist, OpAnalysis())
    assert bad_res.errors
    assert bad_res.errors[0].params == {"variant": "undefined_parameter", "name": "rbase"}
    assert "Paramètre" in bad_res.errors[0].message
    assert "rbase" in bad_res.errors[0].message.lower()


@pytest.mark.ngspice
@skip_without_ngspice
def test_ngspice_transformer_coupled_inductors_and_bad_k() -> None:
    ok_netlist = NetlistResult(
        netlist="\n".join(
            [
                "* #613 transformer 10:1",
                "V1 p1 0 SIN(0 230 50)",
                "Rser p1 p2 1m",
                "L1 p2 0 10",
                "L2 s1 0 0.1",
                "K1 L1 L2 0.999",
                "Rload s1 0 1k",
                ".end",
            ]
        ),
        nets={"p1": ["c1:1"], "p2": ["c2:2"], "s1": ["c4:1"], "0": ["c1:2"]},
        components={
            "V1": "c1",
            "Rser": "c2",
            "L1": "c3",
            "L2": "c4",
            "K1": "c5",
            "Rload": "c6",
        },
    )
    ok_res = run_simulation(ok_netlist, TranAnalysis(stop_time=0.02, max_step=0.0005))
    assert not ok_res.errors
    sec_peak = max(abs(v) for v in _trace_by_name(ok_res, "v(s1)").values)
    assert sec_peak == pytest.approx(23.0, rel=0.05)
    assert _trace_by_name(ok_res, "i(L1)").component_id == "c3"
    assert _trace_by_name(ok_res, "i(L2)").component_id == "c4"

    bad_netlist = NetlistResult(
        netlist="\n".join(
            [
                "* #613 bad k",
                "V1 p1 0 SIN(0 10 50)",
                "L1 p1 0 10",
                "L2 s1 0 0.1",
                "K1 L1 L2 1.5",
                "Rload s1 0 1k",
                ".end",
            ]
        ),
        nets={"p1": ["c1:1"], "s1": ["c3:1"], "0": ["c1:2"]},
        components={"V1": "c1", "L1": "c2", "L2": "c3", "K1": "c4", "Rload": "c5"},
    )
    bad_res = run_simulation(bad_netlist, TranAnalysis(stop_time=0.01, max_step=0.001))
    assert bad_res.errors
    assert bad_res.errors[0].params == {"variant": "non_positive_definite", "name": "K1"}
    assert bad_res.errors[0].targets == [ComponentTarget(comp="c4")]
    assert "|K|" in bad_res.errors[0].message

    bad_3coil_netlist = NetlistResult(
        netlist="\n".join(
            [
                "* #613 bad 3-coil k",
                "V1 p1 0 SIN(0 10 50)",
                "L1 p1 0 10",
                "L2 s1 0 0.1",
                "L3 s2 0 0.1",
                "K1 L1 L2 0.8",
                "K2 L1 L3 0.8",
                "K3 L2 L3 -0.8",
                "R1 s1 0 1k",
                "R2 s2 0 1k",
                ".end",
            ]
        ),
        nets={"p1": ["c1:1"], "s1": ["c3:1"], "s2": ["c4:1"], "0": ["c1:2"]},
        components={
            "V1": "c1",
            "L1": "c2",
            "L2": "c3",
            "L3": "c4",
            "K1": "c5",
            "K2": "c6",
            "K3": "c7",
            "R1": "c8",
            "R2": "c9",
        },
    )
    bad_3coil_res = run_simulation(bad_3coil_netlist, TranAnalysis(stop_time=0.01, max_step=0.001))
    assert bad_3coil_res.errors
    assert bad_3coil_res.errors[0].params.get("variant") == "non_positive_definite"
    assert {t.comp for t in bad_3coil_res.errors[0].targets} == {"c5", "c6", "c7"}
    assert "|K|" not in bad_3coil_res.errors[0].message


@pytest.mark.ngspice
@skip_without_ngspice
def test_ngspice_behavioral_b_sources_op_ac_and_bad_expr() -> None:
    netlist_result = NetlistResult(
        netlist="\n".join(
            [
                "* #614 B sources",
                "V1 in 0 DC 3",
                "B1 out1 0 V = 2*v(in)",
                "R1 out1 0 1k",
                "B2 out2 0 I = 1m*v(in)",
                "R2 out2 0 1k",
                ".end",
            ]
        ),
        nets={"in": ["c1:1"], "out1": ["c2:1"], "out2": ["c4:1"], "0": ["c1:2"]},
        components={"V1": "c1", "B1": "c2", "R1": "c3", "B2": "c4", "R2": "c5"},
    )
    op_res = run_simulation(netlist_result, OpAnalysis())
    assert not op_res.errors
    assert _trace_by_name(op_res, "v(out1)").values[0] == pytest.approx(6.0, rel=1e-4)
    assert _trace_by_name(op_res, "v(out2)").values[0] == pytest.approx(-3.0, rel=1e-4)
    assert _trace_by_name(op_res, "i(B1)").component_id == "c2"
    assert _trace_by_name(op_res, "i(B2)").component_id == "c4"

    ac_res = run_simulation(
        netlist_result,
        AcAnalysis(
            input_source_id="c1", start_frequency=10.0, stop_frequency=100.0, points_per_decade=2
        ),
    )
    assert not ac_res.errors
    assert _trace_by_name(ac_res, "v(out1)").values[0] == pytest.approx(2.0, rel=1e-4)
    assert _trace_by_name(ac_res, "i(B1)").component_id == "c2"
    assert _trace_by_name(ac_res, "i(B2)").component_id == "c4"

    bad_netlist = NetlistResult(
        netlist=(
            "* #614 bad expr\nV1 in 0 DC 3\nB1 out 0 V = 2*unknownfunc(v(in))\nR1 out 0 1k\n.end\n"
        ),
        nets={"in": ["c1:1"], "out": ["c2:1"], "0": ["c1:2"]},
        components={"V1": "c1", "B1": "c2", "R1": "c3"},
    )
    bad_res = run_simulation(bad_netlist, OpAnalysis())
    assert bad_res.errors
    assert bad_res.errors[0].params == {"variant": "unknown_function", "name": "unknownfunc"}
    assert "Fonction" in bad_res.errors[0].message
    assert "unknownfunc" in bad_res.errors[0].message.lower()


@pytest.mark.ngspice
@skip_without_ngspice
def test_ngspice_controlled_sources_efgh_op_and_ac() -> None:
    netlist_result = NetlistResult(
        netlist="\n".join(
            [
                "* #615 E, G, F, H",
                "V1 in 0 DC 2",
                "R1 in 0 1k",
                "E1 eout 0 in 0 10",
                "Re eout 0 1k",
                "G1 gout 0 in 0 1m",
                "Rg gout 0 1k",
                "F1 fout 0 V1 2",
                "Rf fout 0 1k",
                "H1 hout 0 V1 100",
                "Rh hout 0 1k",
                ".end",
            ]
        ),
        nets={
            "in": ["c1:1"],
            "eout": ["c3:1"],
            "gout": ["c5:1"],
            "fout": ["c7:1"],
            "hout": ["c9:1"],
            "0": ["c1:2"],
        },
        components={
            "V1": "c1",
            "R1": "c2",
            "E1": "c3",
            "Re": "c4",
            "G1": "c5",
            "Rg": "c6",
            "F1": "c7",
            "Rf": "c8",
            "H1": "c9",
            "Rh": "c10",
        },
    )
    op_res = run_simulation(netlist_result, OpAnalysis())
    assert not op_res.errors
    assert _trace_by_name(op_res, "v(eout)").values[0] == pytest.approx(20.0, rel=1e-4)
    assert _trace_by_name(op_res, "v(gout)").values[0] == pytest.approx(-2.0, rel=1e-4)
    assert _trace_by_name(op_res, "v(fout)").values[0] == pytest.approx(4.0, rel=1e-4)
    assert _trace_by_name(op_res, "v(hout)").values[0] == pytest.approx(-0.2, rel=1e-4)
    for name, cid in (("i(E1)", "c3"), ("i(G1)", "c5"), ("i(F1)", "c7"), ("i(H1)", "c9")):
        assert _trace_by_name(op_res, name).component_id == cid

    ac_res = run_simulation(
        netlist_result,
        AcAnalysis(
            input_source_id="c1", start_frequency=10.0, stop_frequency=100.0, points_per_decade=2
        ),
    )
    assert not ac_res.errors
    assert _trace_by_name(ac_res, "v(eout)").values[0] == pytest.approx(10.0, rel=1e-4)
    for name, cid in (("i(E1)", "c3"), ("i(G1)", "c5"), ("i(F1)", "c7"), ("i(H1)", "c9")):
        assert _trace_by_name(ac_res, name).component_id == cid


@pytest.mark.ngspice
@skip_without_ngspice
def test_ngspice_pwl_ramp_and_non_increasing_times() -> None:
    ok_netlist = NetlistResult(
        netlist="* #616 pwl\nV1 in 0 PWL(0 0 1m 5)\nR1 in 0 1k\n.end\n",
        nets={"in": ["c1:1"], "0": ["c1:2"]},
        components={"V1": "c1", "R1": "c2"},
    )
    ok_res = run_simulation(ok_netlist, TranAnalysis(stop_time=0.001, max_step=0.0001))
    assert not ok_res.errors
    v_in = _trace_by_name(ok_res, "v(in)").values
    assert v_in[0] == pytest.approx(0.0, abs=1e-6)
    assert v_in[-1] == pytest.approx(5.0, rel=1e-4)
    assert _trace_by_name(ok_res, "i(V1)").component_id == "c1"

    bad_netlist = NetlistResult(
        netlist="* #616 bad pwl\nV1 in 0 PWL(0 0 2m 5 1m 3)\nR1 in 0 1k\n.end\n",
        nets={"in": ["c1:1"], "0": ["c1:2"]},
        components={"V1": "c1", "R1": "c2"},
    )
    bad_res = run_simulation(bad_netlist, TranAnalysis(stop_time=0.002, max_step=0.0001))
    assert bad_res.errors
    assert bad_res.errors[0].params.get("variant") == "pwl_non_increasing"
    assert bad_res.errors[0].targets == [ComponentTarget(comp="c1")]
