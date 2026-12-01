"""Operational amplifiers (#107): ideal model and real model, as .subckt in the netlist."""

import pytest

from app.engines import NgspiceNotFoundError, locate_ngspice, run_simulation
from app.models import OpAnalysis, Schematic
from app.netlist.generate import generate_netlist

MODELS = {"opamp": "OA_IDEAL", "opamp_real": "OA_GENERIC"}


def part(comp_id: str, comp_type: str, name: str | None = None, **params: str) -> dict:
    return {"id": comp_id, "type": comp_type, "name": name, "position": {"x": 0, "y": 0},
            "params": params}  # fmt: skip


def wire(wire_id: str, a: str, b: str) -> dict:
    (ca, pa), (cb, pb) = a.split("."), b.split(".")
    return {"id": wire_id, "from": {"comp": ca, "pin": pa}, "to": {"comp": cb, "pin": pb}}


def inverting(opamp_type: str, vin: float, rf: str = "10k", rails: float = 15) -> Schematic:
    """Inverting amplifier: Vin -> R1 (1k) -> '-' input, R2 (rf) from output to '-'."""
    components = [
        part("vi", "voltage_source", "V1", waveform="dc", dc=str(vin)),
        part("r1", "resistor", "R1", resistance="1k"),
        part("r2", "resistor", "R2", resistance=rf),
        part("x1", opamp_type, "X1", model=MODELS[opamp_type]),
        part("g", "ground"),
        part("lo", "label", net="out"),
    ]
    wires = [
        wire("w1", "vi.+", "r1.1"),
        wire("w2", "vi.-", "g.1"),
        wire("w3", "r1.2", "x1.-"),
        wire("w4", "r2.1", "x1.-"),
        wire("w5", "r2.2", "x1.out"),
        wire("w6", "x1.+", "g.1"),
        wire("w7", "x1.out", "lo.1"),
    ]
    if opamp_type == "opamp_real":  # +/- rails supplies
        components += [
            part("vp", "voltage_source", "VP", waveform="dc", dc=str(rails)),
            part("vn", "voltage_source", "VN", waveform="dc", dc=str(rails)),
        ]
        wires += [
            wire("w8", "vp.+", "x1.V+"),
            wire("w9", "vp.-", "g.1"),
            wire("w10", "vn.+", "g.1"),
            wire("w11", "vn.-", "x1.V-"),
        ]
    return Schematic.model_validate({"components": components, "wires": wires})


# --- Netlist -----------------------------------------------------------------------------


def test_ideal_opamp_netlist() -> None:
    netlist = generate_netlist(inverting("opamp", 0.5), OpAnalysis()).netlist
    assert "X1 0 n2 out OA_IDEAL\n" in netlist
    assert netlist.count(".subckt OA_IDEAL") == 1
    assert ".ends OA_IDEAL\n.op\n.end\n" in netlist  # the model comes after the components


def test_real_opamp_netlist_uses_the_rails() -> None:
    netlist = generate_netlist(inverting("opamp_real", 0.5), OpAnalysis()).netlist
    assert "X1 0 n2 out n3 n4 OA_GENERIC\n" in netlist
    assert netlist.count(".subckt OA_GENERIC") == 1


def test_real_opamp_without_supply_is_an_error() -> None:
    # The rails are pins like the others: forgetting them is reported to the student.
    circuit = inverting("opamp_real", 0.5)
    circuit.wires = [w for w in circuit.wires if w.id not in ("w8", "w11")]
    errors = generate_netlist(circuit, OpAnalysis()).errors
    assert {(e.code, e.targets[0].pin) for e in errors} >= {
        ("PIN_NOT_CONNECTED", "V+"),
        ("PIN_NOT_CONNECTED", "V-"),
    }


# --- With the real ngspice ------------------------------------------------------------------


def has_ngspice() -> bool:
    try:
        locate_ngspice()
    except NgspiceNotFoundError:
        return False
    return True


def output(circuit: Schematic) -> float:
    result = run_simulation(generate_netlist(circuit, OpAnalysis()), OpAnalysis())
    assert result.errors == []
    return next(t for t in result.traces if t.name == "v(out)").values[0]


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
@pytest.mark.parametrize("opamp_type", ["opamp", "opamp_real"])
@pytest.mark.parametrize(("rf", "gain"), [("10k", -10), ("2k", -2), ("47k", -47)])
def test_inverting_amplifier_gain(opamp_type: str, rf: str, gain: float) -> None:
    # Gain = -R2 / R1, with each model (acceptance criterion of #107).
    assert output(inverting(opamp_type, 0.1, rf)) == pytest.approx(0.1 * gain, rel=1e-3)


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
@pytest.mark.parametrize(("vin", "sign"), [(5, -1), (-5, 1)])
def test_real_opamp_saturates_near_its_rails(vin: float, sign: int) -> None:
    # Gain -10 would give -/+50 V: the real model stops about 1.5 V before the +/-15 V rails.
    assert sign * output(inverting("opamp_real", vin)) == pytest.approx(13.5, abs=0.5)


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_ideal_opamp_has_no_limit() -> None:
    assert output(inverting("opamp", 5)) == pytest.approx(-50, rel=1e-3)


# --- Free names: U1 as in LTspice (#417) ----------------------------------------------------


def named(opamp_type: str, *names: str) -> Schematic:
    """The inverting amplifier, its op-amp called `names[0]`; more op-amps for the others."""
    circuit = inverting(opamp_type, 0.5)
    circuit.components[3].name = names[0]
    for i, name in enumerate(names[1:]):
        extra = circuit.components[3].model_copy(update={"id": f"x{i + 2}", "name": name})
        circuit.components.append(extra)
    return circuit


@pytest.mark.parametrize(
    ("name", "element"),
    [("U1", "XU1"), ("Uampli", "XUampli"), ("X1", "X1"), ("XU1", "XU1"), ("x2", "x2")],
)
def test_an_opamp_name_is_free(name: str, element: str) -> None:
    result = generate_netlist(named("opamp", name), OpAnalysis())
    assert result.errors == []
    assert f"\n{element} 0 n2 out OA_IDEAL\n" in result.netlist
    assert result.components[element] == "x1"  # the results find the op-amp again


def test_two_names_for_one_element_are_refused() -> None:
    circuit = named("opamp", "U1", "XU1")
    errors = generate_netlist(circuit, OpAnalysis()).errors
    duplicate = next(e for e in errors if e.code == "DUPLICATE_NAME")
    assert duplicate.message == (
        "U1 et XU1 donnent le même nom XU1 dans la netlist : renomme l'un des deux."
    )
    assert {t.comp for t in duplicate.targets} == {"x1", "x2"}


def test_same_name_twice_keeps_its_message() -> None:
    errors = generate_netlist(named("opamp", "U1", "u1"), OpAnalysis()).errors
    assert "Plusieurs composants s'appellent U1." in [e.message for e in errors]


@pytest.mark.parametrize("name", ["1U", "U-1", "U 1", "_U1"])
def test_an_opamp_name_still_has_rules(name: str) -> None:
    errors = generate_netlist(named("opamp", name), OpAnalysis()).errors
    (error,) = [e for e in errors if e.code == "BAD_PREFIX"]
    assert "commencer par une lettre" in error.message and "U1" in error.message


def test_other_types_keep_their_prefix() -> None:
    circuit = inverting("opamp", 0.5)
    circuit.components[1].name = "U9"  # a resistor
    errors = generate_netlist(circuit, OpAnalysis()).errors
    assert any(e.code == "BAD_PREFIX" and "commencer par R" in e.message for e in errors)


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
@pytest.mark.parametrize("opamp_type", ["opamp", "opamp_real"])
def test_an_opamp_called_u1_simulates(opamp_type: str) -> None:
    circuit = inverting(opamp_type, 0.1, "10k")
    circuit.components[3].name = "U1"
    assert output(circuit) == pytest.approx(-1.0, rel=1e-3)


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
@pytest.mark.parametrize("opamp_type", ["opamp", "opamp_real"])
def test_u1_gives_the_same_traces_as_x1(opamp_type: str) -> None:
    # The engine finds the parts through NetlistResult.components ('XU1' -> 'x1'): naming the
    # op-amp U1 must not change a trace, its link to a component nor a value.
    def traces(name: str) -> list[tuple]:
        circuit = inverting(opamp_type, 0.1, "10k")
        circuit.components[3].name = name
        result = run_simulation(generate_netlist(circuit, OpAnalysis()), OpAnalysis())
        assert result.errors == []
        return sorted(
            (t.name, t.kind, t.net, t.component_id, t.pin, round(t.values[0], 9))
            for t in result.traces
        )

    assert traces("U1") == traces("X1")
