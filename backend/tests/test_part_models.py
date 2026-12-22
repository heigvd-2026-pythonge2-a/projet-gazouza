"""Models of real parts (UA741, LT1011, 2N2222A, 1N4148…): each one is checked with ngspice
against the typical values of its datasheet (links in scripts/opamp_models.py and in the
guide, page « Composants »)."""

import importlib.util
import math
from pathlib import Path

import pytest

from app.engines import NgspiceNotFoundError, locate_ngspice, run_simulation
from app.models import AcAnalysis, Analysis, OpAnalysis, SimulationResult, TranAnalysis
from app.models.netlist import NetlistResult
from app.netlist.library import load_library

LIBRARY = load_library()
SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "opamp_models.py"


def _script():
    spec = importlib.util.spec_from_file_location("opamp_models", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


OPAMP_MODELS = _script()


def model(component_type: str, name: str) -> str:
    return LIBRARY[component_type].models[name]


def test_the_library_matches_the_generator() -> None:
    # The op-amp models are written by scripts/opamp_models.py: run it after a change.
    models = LIBRARY["opamp_real"].models
    choice = next(p for p in LIBRARY["opamp_real"].params if p.name == "model")
    labels = {o.value: o.label for o in choice.options}
    for value, label, text in OPAMP_MODELS.models():
        assert models[value] == text
        assert labels[value] == label


def test_every_generated_model_is_offered_with_its_source() -> None:
    choice = next(p for p in LIBRARY["opamp_real"].params if p.name == "model")
    offered = {o.value for o in choice.options}
    for part in [*OPAMP_MODELS.OPAMPS, *OPAMP_MODELS.COMPARATORS]:
        assert part.name in offered
        assert part.source.startswith("https://")


# --- With the real ngspice ------------------------------------------------------------------


def has_ngspice() -> bool:
    try:
        locate_ngspice()
    except NgspiceNotFoundError:
        return False
    return True


pytestmark_ngspice = [
    pytest.mark.ngspice,
    pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available"),
]


def simulate(netlist: str, analysis: Analysis, *nets: str, sources: tuple[str, ...] = ()):
    result: SimulationResult = run_simulation(
        NetlistResult(
            netlist=netlist,
            nets={n: [] for n in nets},
            components={s: s for s in sources},
        ),
        analysis,
    )
    assert result.errors == []
    return result


def trace(result: SimulationResult, name: str) -> list[float]:
    return next(t for t in result.traces if t.name == name).values


def ngspice(func):
    for mark in reversed(pytestmark_ngspice):
        func = mark(func)
    return func


# --- Op-amps --------------------------------------------------------------------------------


def supplies_of(name: str) -> tuple[float, float]:
    return (5, 0) if name == "MCP6002" else (15, -15)


@ngspice
@pytest.mark.parametrize("part", OPAMP_MODELS.OPAMPS, ids=lambda a: a.name)
def test_opamp_gain_bandwidth(part) -> None:
    # Inverting amplifier of gain 100: its -3 dB frequency times 101 is the GBW.
    vp, vn = supplies_of(part.name)
    mid = (vp + vn) / 2
    netlist = (
        f"* gbw\nV1 vp 0 DC {vp}\nV2 vn 0 DC {vn}\nVm ref 0 DC {mid}\nV3 in ref DC 0 AC 1\n"
        f"R1 in n 1k\nR2 n out 100k\nX1 ref n out vp vn {part.name}\n"
        f"{model('opamp_real', part.name)}\n.end\n"
    )
    analysis = AcAnalysis(
        input_source_id="V3", start_frequency=10, stop_frequency=100e6, points_per_decade=50
    )
    result = simulate(netlist, analysis, "out", sources=("V3",))
    out = next(t for t in result.traces if t.name == "v(out)")
    assert out.imag is not None
    gains = [math.hypot(re, im) for re, im in zip(out.values, out.imag, strict=True)]
    assert gains[0] == pytest.approx(100, rel=0.01)
    assert result.axis is not None
    f3db = next(f for f, g in zip(result.axis.values, gains, strict=True) if g < 100 / 2**0.5)
    assert f3db * 101 == pytest.approx(part.gbw, rel=0.1)


@ngspice
@pytest.mark.parametrize("part", OPAMP_MODELS.OPAMPS, ids=lambda a: a.name)
def test_opamp_slew_rate(part) -> None:
    # Follower driven by a big step: the output rises at the slew rate.
    vp, vn = supplies_of(part.name)
    mid = (vp + vn) / 2
    step = 1.5 if vp == 5 else 5
    lo, hi = mid - step, mid + step
    t_end = max(80 * step / part.slew, 20e-6)
    netlist = (
        f"* slew\nV1 vp 0 DC {vp}\nV2 vn 0 DC {vn}\n"
        f"V3 in 0 PULSE({lo} {hi} {t_end / 4} 1n 1n {t_end / 2} {t_end})\n"
        f"X1 in out out vp vn {part.name}\nRL out {mid} 10k\n"
        f"{model('opamp_real', part.name)}\n.end\n"
    )
    result = simulate(netlist, TranAnalysis(stop_time=t_end, max_step=t_end / 4000), "out")
    assert result.axis is not None
    times, out = result.axis.values, trace(result, "v(out)")
    a, b = lo + 0.2 * (hi - lo), lo + 0.8 * (hi - lo)
    ta = next(t for t, v in zip(times, out, strict=True) if t > t_end / 4 and v > a)
    tb = next(t for t, v in zip(times, out, strict=True) if t > t_end / 4 and v > b)
    assert (b - a) / (tb - ta) == pytest.approx(part.slew, rel=0.15)


@ngspice
@pytest.mark.parametrize("part", OPAMP_MODELS.OPAMPS, ids=lambda a: a.name)
def test_opamp_output_swing(part) -> None:
    # Gain -10 driven far past saturation, 10 kOhm load: the output stops at the datasheet's
    # distance from each rail (plus the small drop in the output resistance).
    vp, vn = supplies_of(part.name)
    mid = (vp + vn) / 2
    netlist = (
        f"* swing\nV1 vp 0 DC {vp}\nV2 vn 0 DC {vn}\nVm ref 0 DC {mid}\n"
        f"V3 in ref SIN(0 {vp - vn} 1k)\nR1 in n 10k\nR2 n out 100k\n"
        f"X1 ref n out vp vn {part.name}\nRL out ref 10k\n"
        f"{model('opamp_real', part.name)}\n.end\n"
    )
    out = trace(simulate(netlist, TranAnalysis(stop_time=2e-3, max_step=2e-6), "out"), "v(out)")
    drop = 0.02 * (vp - vn) / 2 + 0.01
    assert vp - max(out) == pytest.approx(part.swing_high, abs=drop)
    assert min(out) - vn == pytest.approx(part.swing_low, abs=drop)


@ngspice
def test_ad820_follows_a_signal_on_a_single_5v_supply() -> None:
    # TP6 (rail to rail): gain 2 around 2.5 V on 0 / +5 V, output close to both rails.
    netlist = (
        "* ad820\nV1 vp 0 DC 5\nV2 vn 0 DC 0\nVm ref 0 DC 2.5\nV3 in 0 SIN(2.5 2 1k)\n"
        "R1 n ref 10k\nR2 n out 10k\nX1 in n out vp vn AD820\nRL out ref 10k\n"
        f"{model('opamp_real', 'AD820')}\n.end\n"
    )
    out = trace(simulate(netlist, TranAnalysis(stop_time=2e-3, max_step=2e-6), "out"), "v(out)")
    assert 4.9 < max(out) < 5.0
    assert 0 < min(out) < 0.1


# --- Comparators ----------------------------------------------------------------------------


@ngspice
@pytest.mark.parametrize(("pull_up", "v_ol"), [("1.5k", 0.25), ("240", 0.7)])
def test_lt1011_output_low_against_the_sink_current(pull_up: str, v_ol: float) -> None:
    # Datasheet: V_OL 0.25 V at 8 mA, 0.7 V at 50 mA (pull-up to +12 V).
    netlist = (
        "* lt1011\nV1 vp 0 DC 12\nV2 vn 0 DC -12\nV3 in 0 DC 2\nVr ref 0 DC 1.5\n"
        f"X1 ref in out vp vn LT1011\nRp vp out {pull_up}\n"
        f"{model('opamp_real', 'LT1011')}\n.end\n"
    )
    out = trace(simulate(netlist, OpAnalysis(), "out"), "v(out)")[0]
    assert out == pytest.approx(v_ol, abs=0.05)


@ngspice
def test_lt1011_is_open_collector() -> None:
    # Input below the reference: the output transistor is off, the pull-up sets the output.
    netlist = (
        "* lt1011 off\nV1 vp 0 DC 12\nV2 vn 0 DC -12\nV3 in 0 DC 1\nVr ref 0 DC 1.5\n"
        "X1 ref in out vp vn LT1011\nRp vp out 1k\n"
        f"{model('opamp_real', 'LT1011')}\n.end\n"
    )
    assert trace(simulate(netlist, OpAnalysis(), "out"), "v(out)")[0] == pytest.approx(12, abs=1e-3)


@ngspice
def test_lt1011_response_time() -> None:
    # Datasheet: 150 ns for a 100 mV step with 5 mV overdrive, 500 Ohm pull-up to 5 V.
    netlist = (
        "* lt1011 speed\nV1 vp 0 DC 15\nV2 vn 0 DC -15\nV5 v5 0 DC 5\n"
        "V3 in 0 PULSE(-0.095 0.005 1u 1n 1n 5u 10u)\nX1 in 0 out vp vn LT1011\n"
        f"Rp v5 out 500\n{model('opamp_real', 'LT1011')}\n.end\n"
    )
    result = simulate(netlist, TranAnalysis(stop_time=4e-6, max_step=2e-9), "out")
    assert result.axis is not None
    times, out = result.axis.values, trace(result, "v(out)")
    t50 = next(t for t, v in zip(times, out, strict=True) if t > 1e-6 and v > 2.5)
    assert 100e-9 < t50 - 1e-6 < 250e-9


@ngspice
def test_lt1018_schmitt_trigger() -> None:
    # TP5: non-inverting trigger on +-4 V, R2 = 47k: thresholds near +-2.5 V. The feedback
    # takes about 85 uA from the high output, less than the 250 uA the part gives.
    netlist = (
        "* lt1018\nV1 vp 0 DC 4\nV2 vn 0 DC -4\nV3 in 0 PULSE(-4 4 0 0.5 0.5 0 1)\n"
        "R1 in n 29.4k\nR2 n out 47k\nX1 n 0 out vp vn LT1018\n"
        f"{model('opamp_real', 'LT1018')}\n.end\n"
    )
    result = simulate(netlist, TranAnalysis(stop_time=1, max_step=1e-4), "out", "in")
    out, vin = trace(result, "v(out)"), trace(result, "v(in)")
    assert 3.9 < max(out) < 4
    assert -4 < min(out) < -3.9
    rising = next(vin[i] for i in range(1, len(out)) if out[i] > 0 >= out[i - 1])
    assert rising == pytest.approx(2.5, abs=0.1)
    falling = next(vin[i] for i in range(1, len(out)) if out[i] < 0 <= out[i - 1])
    assert falling == pytest.approx(-2.5, abs=0.1)


@ngspice
@pytest.mark.parametrize(("load", "current"), [("40k", None), ("4k", 250e-6)])
def test_lt1018_output_source_current(load: str, current: float | None) -> None:
    # Datasheet: 250 uA typical. A small load leaves the output close to V+, a bigger one
    # takes the whole current and the output drops.
    netlist = (
        "* lt1018 source\nV1 vp 0 DC 5\nV2 vn 0 DC 0\nV3 in 0 DC 2\nVr ref 0 DC 1\n"
        f"X1 in ref out vp vn LT1018\nRL out 0 {load}\n"
        f"{model('opamp_real', 'LT1018')}\n.end\n"
    )
    out = trace(simulate(netlist, OpAnalysis(), "out"), "v(out)")[0]
    assert out == pytest.approx(4.965 if current is None else current * 4e3, abs=0.02)


@ngspice
@pytest.mark.parametrize("step", [0.5e-6, 1e-6, 2e-6])
def test_lt1018_astable(step: float) -> None:
    # TP7 (#743): the high output holds, and changes state only once at each threshold.
    # Expected values: the same circuit simulated in LTspice 26.2.1.
    netlist = (
        "* lt1018 astable\nX1 vf vc out vp vn LT1018\nR1 0 vf 47k\nR2 vf out 68k\n"
        "R3a vc n1 56k\nR3b n1 out 8.2k\nC1 vc 0 18n\nV3 vp 0 DC 4\nV4 vn 0 DC -4\n"
        f".ic v(vc)=0\n{model('opamp_real', 'LT1018')}\n.end\n"
    )
    result = simulate(netlist, TranAnalysis(stop_time=14e-3, max_step=step), "out", "vc")
    assert result.axis is not None
    points = list(
        zip(result.axis.values, trace(result, "v(out)"), trace(result, "v(vc)"), strict=True)
    )
    points = [p for p in points if p[0] > 8e-3]
    out = [p[1] for p in points]
    assert max(out) == pytest.approx(3.93, abs=0.05)
    assert min(out) == pytest.approx(-3.97, abs=0.05)
    assert max(p[2] for p in points) == pytest.approx(1.62, abs=0.03)
    assert min(p[2] for p in points) == pytest.approx(-1.63, abs=0.03)
    changes = [b[0] for a, b in zip(points, points[1:], strict=False) if (a[1] > 0) != (b[1] > 0)]
    lengths = [b - a for a, b in zip(changes, changes[1:], strict=False)]
    assert len(changes) in (5, 6)
    assert lengths == pytest.approx([1.014e-3] * len(lengths), rel=0.02)


# --- Bipolar transistors --------------------------------------------------------------------

# (model, h_FE range at (I_C, V_CE), V_CE(sat) limit at (I_C, I_B)), from the datasheets.
BJTS = [
    ("npn", "Q2N2222A", (100, 300), (150e-3, 10), 0.3, (150e-3, 15e-3)),
    ("npn", "QBC547B", (200, 450), (2e-3, 5), 0.2, (100e-3, 5e-3)),
    ("npn", "QBC337_40", (250, 630), (100e-3, 1), 0.7, (500e-3, 50e-3)),
    ("npn", "QBD139", (40, 250), (150e-3, 2), 0.5, (500e-3, 50e-3)),
    ("npn", "QTIP31C", (25, 200), (1, 4), 1.2, (3, 375e-3)),
    ("pnp", "Q2N2907A", (100, 300), (150e-3, 10), 0.4, (150e-3, 15e-3)),
    ("pnp", "QBC557B", (180, 460), (2e-3, 5), 0.3, (100e-3, 5e-3)),
    ("pnp", "QBC327_40", (250, 630), (100e-3, 1), 0.7, (500e-3, 50e-3)),
    ("pnp", "QBD140", (40, 250), (150e-3, 2), 0.5, (500e-3, 50e-3)),
    ("pnp", "QTIP32C", (25, 200), (1, 4), 1.2, (3, 375e-3)),
]


def _sign(kind: str) -> int:
    return 1 if kind == "npn" else -1


@ngspice
@pytest.mark.parametrize(
    ("kind", "name", "hfe", "at", "vce_sat", "sat_at"), BJTS, ids=[b[1] for b in BJTS]
)
def test_bjt_current_gain(kind, name, hfe, at, vce_sat, sat_at) -> None:
    # The collector current is forced; a high-gain loop drives the base so that V_CE is the
    # datasheet's. h_FE = I_C / I_B.
    ic, vce = at
    s = _sign(kind)
    netlist = (
        f"* hfe\nIc {'0 c' if s > 0 else 'c 0'} DC {ic}\nVr ref 0 DC {s * vce}\n"
        f"Eb bb 0 c ref {s * 1000}\nVb bb b DC 0\nRl c 0 1G\nQ1 c b 0 {name}\n"
        f"{model(kind, name)}\n.end\n"
    )
    result = simulate(netlist, OpAnalysis(), "c", sources=("Vb",))
    ib = abs(trace(result, "i(Vb)")[0])
    assert hfe[0] <= ic / ib <= hfe[1]


@ngspice
@pytest.mark.parametrize(
    ("kind", "name", "hfe", "at", "vce_sat", "sat_at"), BJTS, ids=[b[1] for b in BJTS]
)
def test_bjt_saturation_voltage(kind, name, hfe, at, vce_sat, sat_at) -> None:
    ic, ib = sat_at
    s = _sign(kind)
    flow = "0 {}" if s > 0 else "{} 0"
    netlist = (
        f"* vcesat\nIc {flow.format('c')} DC {ic}\nIb {flow.format('b')} DC {ib}\n"
        f"Q1 c b 0 {name}\n{model(kind, name)}\n.end\n"
    )
    vce = abs(trace(simulate(netlist, OpAnalysis(), "c"), "v(c)")[0])
    assert 0 < vce <= vce_sat


# --- Diodes ---------------------------------------------------------------------------------

# (type, model, forward current, forward voltage range) from the datasheets.
DIODES = [
    ("diode", "D1N4148", 10e-3, (0.6, 1.0)),
    ("diode", "D1N4001", 1, (0.88, 0.98)),
    ("diode", "D1N4007", 1, (0.88, 0.98)),
    ("diode", "D1N5819", 0.1, (0.2, 0.34)),
    ("diode", "D1N5819", 1, (0.4, 0.6)),
    ("diode", "D1N5819", 3, (0.6, 0.9)),
    ("diode", "DBAT54", 0.1e-3, (0.2, 0.24)),
    ("diode", "DBAT54", 10e-3, (0.33, 0.37)),
    ("diode", "DBAT54", 100e-3, (0.49, 0.55)),
]


@ngspice
@pytest.mark.parametrize(("kind", "name", "current", "vf"), DIODES, ids=lambda x: str(x))
def test_diode_forward_voltage(kind, name, current, vf) -> None:
    netlist = f"* vf\nI1 0 a DC {current}\nD1 a 0 {name}\n{model(kind, name)}\n.end\n"
    voltage = trace(simulate(netlist, OpAnalysis(), "a"), "v(a)")[0]
    assert vf[0] <= voltage <= vf[1]


# (model, V_Z, test current I_ZT): the datasheet allows +-5 %.
ZENERS = [
    ("D1N4728A", 3.3, 76e-3),
    ("D1N4733A", 5.1, 49e-3),
    ("D1N4742A", 12, 21e-3),
    ("D1N4744A", 15, 17e-3),
]


@ngspice
@pytest.mark.parametrize(("name", "vz", "izt"), ZENERS, ids=[z[0] for z in ZENERS])
def test_zener_voltage(name: str, vz: float, izt: float) -> None:
    netlist = f"* vz\nI1 0 k DC {izt}\nD1 0 k {name}\n{model('zener', name)}\n.end\n"
    voltage = trace(simulate(netlist, OpAnalysis(), "k"), "v(k)")[0]
    assert voltage == pytest.approx(vz, rel=0.05)


# --- MOSFETs --------------------------------------------------------------------------------

# (model, V_GS(th) range at I_D, R_DS(on) limit at (V_GS, I_D)) from the datasheets.
MOSFETS = [
    ("M2N7000", (0.4, 3.0), 1e-3, 5.0, (10, 0.5)),
    ("MBS170", (0.8, 3.0), 1e-3, 5.0, (10, 0.2)),
    ("MIRF540N", (2.0, 4.0), 250e-6, 0.044, (10, 16)),
    ("MIRLZ44N", (1.0, 2.0), 250e-6, 0.035, (4, 21)),
    ("MIRLZ44N", (1.0, 2.0), 250e-6, 0.025, (5, 25)),
    ("MIRLZ44N", (1.0, 2.0), 250e-6, 0.022, (10, 25)),
]


@ngspice
@pytest.mark.parametrize(("name", "vth", "id_th", "rds", "rds_at"), MOSFETS, ids=str)
def test_mosfet_threshold_and_on_resistance(name, vth, id_th, rds, rds_at) -> None:
    # Threshold: gate tied to drain, the datasheet's current forced.
    netlist = f"* vth\nI1 0 d DC {id_th}\nM1 d d 0 0 {name}\n{model('nmos', name)}\n.end\n"
    assert vth[0] <= trace(simulate(netlist, OpAnalysis(), "d"), "v(d)")[0] <= vth[1]
    vgs, drain = rds_at
    netlist = (
        f"* rds\nVg g 0 DC {vgs}\nI1 0 d DC {drain}\nM1 d g 0 0 {name}\n"
        f"{model('nmos', name)}\n.end\n"
    )
    assert 0 < trace(simulate(netlist, OpAnalysis(), "d"), "v(d)")[0] / drain <= rds
