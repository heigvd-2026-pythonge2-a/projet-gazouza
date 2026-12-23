"""LTspice .asc import (#110): one part per step of the plan (20a to 20d), then golden tests."""

import time
from pathlib import Path

import pytest
from pydantic import TypeAdapter

from app.engines import NgspiceNotFoundError, locate_ngspice, run_simulation
from app.importers.asc import (
    AscFormatError,
    AscImport,
    _library_model,
    _Match,
    _small_signal,
    _touching,
    _zener_voltage,
    import_asc,
)
from app.importers.asc_reader import AscWire, decode, read_asc
from app.importers.asc_symbols import parse_orientation, place, symbol_key
from app.models import (
    AcAnalysis,
    Analysis,
    Component,
    DcAnalysis,
    JunctionEnd,
    NoiseAnalysis,
    OpAnalysis,
    PinEnd,
    PinTarget,
    Point,
    Schematic,
    TfAnalysis,
    TranAnalysis,
)
from app.netlist.connectivity import build_nodes
from app.netlist.generate import generate_netlist
from app.netlist.library import get_library

FIXTURES_DIR = Path(__file__).resolve().parents[2] / "shared" / "fixtures"
ASC_CIRCUITS = sorted(p.parent.name for p in FIXTURES_DIR.glob("*/circuit.asc"))

HEADER = "Version 4\nSHEET 1 880 680\n"


def asc(*lines: str) -> str:
    return HEADER + "\n".join(lines) + "\n"


# --- 20a. Reading the file ---------------------------------------------------------------------


def test_read_lines() -> None:
    parsed = read_asc(
        asc(
            "WIRE 0 16 80 16",
            "FLAG 0 96 0",
            "SYMBOL res 64 32 R270",
            "WINDOW 0 32 56 VTop 2",
            "SYMATTR InstName R1",
            "SYMATTR Value 1k",
            "TEXT 0 152 Left 2 !.tran 5m",
            "TEXT 0 200 Left 2 ;a comment",
        )
    )
    assert (parsed.wires[0].x1, parsed.wires[0].x2) == (0, 80)
    assert parsed.flags[0].name == "0"
    symbol = parsed.symbols[0]
    assert (symbol.name, symbol.x, symbol.y, symbol.orientation) == ("res", 64, 32, "R270")
    assert symbol.attributes == {"InstName": "R1", "Value": "1k"}
    assert parsed.directives == [".tran 5m"]  # the comment is not a directive


def test_blank_lines_before_version_are_accepted() -> None:
    # A text editor may add an empty line at the top of the file.
    assert read_asc("\n\n" + asc("FLAG 0 0 0")).flags[0].name == "0"


def test_several_directives_in_one_text() -> None:
    assert read_asc(asc("TEXT 0 0 Left 2 !.op\\n.tran 1m")).directives == [".op", ".tran 1m"]


def test_comments_are_read_as_texts() -> None:
    parsed = read_asc(asc("TEXT 32 -48 VRight 3 ;Entrée\\n10 V", "TEXT 0 0 Left x ;sans taille"))
    assert [(t.x, t.y, t.alignment, t.size, t.content) for t in parsed.texts] == [
        (32, -48, "VRight", 3, "Entrée\n10 V"),
        (0, 0, "Left", 2, "sans taille"),
    ]


@pytest.mark.parametrize(
    ("line", "style"),
    [
        ("TEXT 32 -48 Left 2 ;note", {"size": "normal", "align": "left", "rotation": 0}),
        ("TEXT 32 -48 Right 0 ;note", {"size": "small", "align": "right", "rotation": 0}),
        ("TEXT 32 -48 Center 3 ;note", {"size": "large", "align": "center", "rotation": 0}),
        ("TEXT 32 -48 VTop 5 ;note", {"size": "title", "align": "center", "rotation": 90}),
        ("TEXT 32 -48 VLeft 1 ;note", {"size": "small", "align": "left", "rotation": 90}),
    ],
)
def test_comments_become_free_texts(line: str, style: dict[str, object]) -> None:
    (text,) = import_asc(asc(line)).schematic.texts
    assert text.id == "t1"
    assert text.position == Point(x=2, y=-3)  # LTspice units / 16
    assert text.content == "note"
    assert text.model_dump(include=set(style)) == style


def test_empty_comments_and_directives_are_not_texts() -> None:
    result = import_asc(asc("TEXT 0 0 Left 2 ;   ", "TEXT 0 0 Left 2 !.op"))
    assert result.schematic.texts == []


def test_long_comment_is_cut_to_the_text_limit() -> None:
    (text,) = import_asc(asc("TEXT 0 0 Left 2 ;" + "a" * 3000)).schematic.texts
    assert len(text.content) == 2000


@pytest.mark.parametrize(
    "data",
    [
        HEADER.encode("utf-16"),  # LTspice XVII: UTF-16 with BOM
        HEADER.encode("utf-16-le"),  # without BOM
        HEADER.encode("utf-8"),
        HEADER.encode("latin-1"),
    ],
)
def test_decode_the_encodings_of_ltspice(data: bytes) -> None:
    assert decode(data).startswith("Version 4")


def test_decode_latin1_values() -> None:
    assert "1µ" in decode((HEADER + "SYMATTR Value 1µ\n").encode("latin-1"))


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("hello", "Version"),
        (asc("WIRE 0 0 16"), "fil incomplet"),
        (asc("WIRE a b c d"), "coordonnées invalides"),
        (asc("FLAG 0 0"), "étiquette incomplète"),
        (asc("SYMBOL res 0 0"), "symbole incomplet"),
    ],
)
def test_unreadable_files(text: str, message: str) -> None:
    with pytest.raises(AscFormatError, match=message):
        read_asc(text)


def test_file_too_large() -> None:
    with pytest.raises(AscFormatError, match="volumineux"):
        decode(b" " * 2_000_000)


def test_text_too_large() -> None:
    # The route receives text, not bytes: the limit must hold there too.
    with pytest.raises(AscFormatError, match="volumineux"):
        import_asc(HEADER + " " * 2_000_000)


# --- 20b. Symbols and pin positions ------------------------------------------------------------


@pytest.mark.parametrize(
    ("orientation", "expected"),
    [
        ("R0", (16, 96)),
        ("R90", (-96, 16)),  # 90 degrees clockwise, y axis down
        ("R180", (-16, -96)),
        ("R270", (96, -16)),
        ("M0", (-16, 96)),  # mirror x -> -x
        # LTspice rotates first, then mirrors (checked with `LTspice.exe -netlist`).
        ("M90", (96, 16)),
        ("M180", (16, -96)),
        ("M270", (-96, -16)),
    ],
)
def test_place_a_pin(orientation: str, expected: tuple[int, int]) -> None:
    rotation, mirror = parse_orientation(orientation)
    assert place(16, 96, rotation, mirror) == expected


@pytest.mark.parametrize(
    ("orientation", "psice"),
    [("R0", (0, False)), ("R270", (270, False)), ("M0", (0, True)), ("M90", (270, True)),
     ("M180", (180, True)), ("M270", (90, True))],
)  # fmt: skip
def test_orientation_in_the_psice_convention(orientation: str, psice: tuple[int, bool]) -> None:
    """Psice mirrors first, then turns clockwise: an LTspice Mn is a mirror then -n degrees."""
    assert parse_orientation(orientation) == psice


def test_mirrored_and_turned_resistor_is_connected() -> None:
    # R1 in M90 lies horizontally, its pins at (16, 16) and (96, 16) (as LTspice netlists it).
    result = import_asc(asc("SYMBOL res 0 0 M90", "SYMATTR InstName R1",
                            "FLAG 16 16 a", "FLAG 96 16 b"))  # fmt: skip
    assert sorted(sorted(ends(w)) for w in result.schematic.wires) == [
        [("c1", "1"), ("c2", "1")],
        [("c1", "2"), ("c3", "1")],
    ]
    assert result.schematic.components[0].rotation == 270


@pytest.mark.parametrize("orientation", ["R45", "X0", ""])
def test_unknown_orientation(orientation: str) -> None:
    with pytest.raises(ValueError):
        parse_orientation(orientation)


def test_symbol_key_ignores_the_folder_and_the_case() -> None:
    assert symbol_key("Misc\\RES") == symbol_key("res") == "res"


@pytest.mark.parametrize(
    ("symbol", "psice_type", "pins", "value", "param", "expected"),
    [
        ("polcap", "capacitor", [(16, 0), (16, 64)], "100µ", "capacitance", "100u"),
        ("ind2", "inductor", [(16, 16), (16, 96)], "10m", "inductance", "10m"),
        ("schottky", "diode", [(16, 0), (16, 64)], "1N5817", "model", "D_SIGNAL"),
        ("Misc\\battery", "voltage_source", [(0, 16), (0, 96)], "9", "dc", "9"),
        ("res2", "resistor", [(16, 0), (16, 64)], "4.7k", "resistance", "4.7k"),
        ("Misc\\EuropeanResistor", "resistor", [(16, 16), (16, 96)], "10k", "resistance", "10k"),
        ("Misc\\EuropeanCap", "capacitor", [(16, 0), (16, 64)], "100n", "capacitance", "100n"),
        ("Misc\\EuropeanPolcap", "capacitor", [(16, 0), (16, 64)], "10µ", "capacitance", "10u"),
    ],
)
def test_symbol_variants_are_imported(
    symbol: str,
    psice_type: str,
    pins: list[tuple[int, int]],
    value: str,
    param: str,
    expected: str,
) -> None:
    (a, b) = pins
    result = import_asc(asc(f"SYMBOL {symbol} 0 0 R0", "SYMATTR InstName X1",
                            f"SYMATTR Value {value}", f"FLAG {a[0]} {a[1]} in",
                            f"FLAG {b[0]} {b[1]} out"))  # fmt: skip
    component = result.schematic.components[0]
    assert component.type == psice_type
    assert component.params[param] == expected
    assert len(result.schematic.wires) == 2  # both pins touch their flag
    assert not any("pas pris en charge" in m for m in result.warnings + result.errors)


# --- 20c. Connections --------------------------------------------------------------------------


def ends(wire) -> set:
    return {
        (e.comp, e.pin) if isinstance(e, PinEnd) else e.junction
        for e in (wire.from_, wire.to)
        if isinstance(e, PinEnd | JunctionEnd)
    }


def test_two_pins_give_one_wire() -> None:
    result = import_asc(asc("WIRE 0 16 80 16", "SYMBOL voltage 0 0 R0", "SYMATTR InstName V1",
                            "SYMBOL res 64 32 R270", "SYMATTR InstName R1"))  # fmt: skip
    assert [ends(w) for w in result.schematic.wires] == [{("c1", "+"), ("c2", "1")}]


def test_three_pins_meet_at_a_junction() -> None:
    result = import_asc(FIXTURES_DIR.joinpath("loaded_divider_dc", "circuit.asc").read_bytes())
    junctions = result.schematic.junctions
    assert len(junctions) == 1
    around = [ends(w) for w in result.schematic.wires if junctions[0].id in ends(w)]
    assert sorted(next(e for e in pair if e != "j1") for pair in around) == [
        ("c2", "2"),
        ("c3", "1"),
        ("c4", "1"),
    ]


def test_pin_in_the_middle_of_a_wire_is_connected() -> None:
    # The wire goes from x=0 to x=160; R1's pin 1 (at x=80) touches its middle: a "T".
    result = import_asc(asc("WIRE 0 16 160 16", "SYMBOL voltage 0 0 R0", "SYMATTR InstName V1",
                            "SYMBOL res 64 0 R0", "SYMATTR InstName R1",
                            "FLAG 160 16 out"))  # fmt: skip
    assert len(result.schematic.junctions) == 1
    assert len(result.schematic.wires) == 3


@pytest.mark.parametrize(
    ("wire", "inside", "outside"),
    [
        (AscWire(0, 16, 160, 16), [(80, 16)], [(0, 16), (160, 16), (80, 32), (176, 16)]),
        (AscWire(160, 16, 0, 16), [(80, 16)], [(0, 16), (160, 16)]),  # drawn right to left
        (AscWire(32, 96, 32, 0), [(32, 48), (32, 16)], [(32, 0), (32, 96), (48, 48)]),
        (AscWire(0, 0, 64, 64), [(32, 32)], [(0, 0), (64, 64), (32, 48)]),  # diagonal
        (AscWire(16, 16, 16, 16), [], [(16, 16)]),  # zero length
    ],
)
def test_touching_points(
    wire: AscWire, inside: list[tuple[int, int]], outside: list[tuple[int, int]]
) -> None:
    found = {point for point, _ in _touching({*inside, *outside}, [wire])}
    assert found == set(inside)


def test_big_file_is_imported_quickly() -> None:
    # 20 000 wires fit in the 1 MiB limit; comparing every point with every wire took minutes.
    wires = [f"WIRE {i * 32} 0 {i * 32 + 32} 0" for i in range(20_000)]
    start = time.perf_counter()
    result = import_asc(asc(*wires))
    assert time.perf_counter() - start < 5
    assert result.schematic.wires == []  # no component: nothing to draw


def test_pins_at_the_same_place_are_connected() -> None:
    # No wire at all: the flag sits on the pin.
    result = import_asc(asc("SYMBOL voltage 0 0 R0", "SYMATTR InstName V1", "FLAG 0 96 0"))
    assert [ends(w) for w in result.schematic.wires] == [{("c1", "-"), ("c2", "1")}]


def test_lonely_pin_gives_no_wire() -> None:
    result = import_asc(asc("SYMBOL res 0 0 R0", "SYMATTR InstName R1"))
    assert result.schematic.wires == []  # the netlist will say PIN_NOT_CONNECTED


def test_flags() -> None:
    result = import_asc(asc("FLAG 0 0 0", "FLAG 0 16 GND", "FLAG 0 32 out", "FLAG 0 48 V out",
                            "FLAG 0 64 15", "FLAG 0 80 n3"))  # fmt: skip
    components = result.schematic.components
    assert [c.type for c in components] == ["ground", "ground", "label", "label", "label", "label"]
    assert [c.params["net"] for c in components[2:]] == ["out", "V_out", "N_15", "N_n3"]
    assert len(result.warnings) == 3  # the 3 renamed nodes
    # Same text as in frontend/src/i18n/diagnostics.test.ts.
    assert result.warnings[1] == (
        "Le nœud « 15 » est renommé « N_15 » (nom refusé par Psice ou déjà pris)."
    )


@pytest.mark.parametrize("name", ["v+", "v-", "+15", "-15", "5V", "2x", "Out+", "a_b"])
def test_names_psice_accepts_are_kept(name: str) -> None:
    # The importer follows the rule of the labels (#741): no renaming, so no warning.
    result = import_asc(asc(f"FLAG 0 0 {name}"))
    assert [c.params["net"] for c in result.schematic.components] == [name]
    assert result.warnings == []


@pytest.mark.parametrize(
    ("names", "nets"),
    [
        (["v+", "V+"], ["v+", "v+"]),  # one node: LTspice ignores the case
        (["v$", "v_"], ["v_", "v__2"]),  # two nodes stay apart
        (["+", "$"], ["N_+", "N__"]),  # not one letter or digit
    ],
)
def test_two_names_never_become_one(names: list[str], nets: list[str]) -> None:
    result = import_asc(asc(*(f"FLAG 0 {64 * i} {name}" for i, name in enumerate(names))))
    assert [c.params["net"] for c in result.schematic.components] == nets


def test_iopin_gives_the_label_direction() -> None:
    # IOPIN In / Out / BiDir (#234); unknown, lonely or incomplete ones are ignored.
    result = import_asc(asc("FLAG 0 0 a", "IOPIN 0 0 In", "FLAG 0 16 b", "IOPIN 0 16 Out",
                            "FLAG 0 32 c", "IOPIN 0 32 BiDir", "FLAG 0 48 d", "IOPIN 0 48 Up",
                            "FLAG 0 64 e", "IOPIN 99 99 In", "IOPIN 0 80", "IOPIN a b In",
                            "FLAG 0 80 0", "IOPIN 0 80 In"))  # fmt: skip
    components = result.schematic.components
    assert [c.params.get("direction") for c in components[:5]] == [
        "input", "output", "bidir", "auto", "auto",
    ]  # fmt: skip
    assert components[5].type == "ground" and components[5].params == {}
    assert result.errors == [] and result.warnings == []


def test_iopin_does_not_change_the_netlist() -> None:
    lines = ["SYMBOL voltage 0 0 R0", "SYMATTR InstName V1", "SYMATTR Value 5", "FLAG 0 96 0",
             "FLAG 0 16 out"]  # fmt: skip
    netlists = [
        generate_netlist(import_asc(asc(*extra)).schematic, OpAnalysis()).netlist
        for extra in (lines, [*lines, "IOPIN 0 16 Out"])
    ]
    assert netlists[0] == netlists[1]


# --- 20d. Values, sources and directives -------------------------------------------------------


def source(value: str, value2: str = "", symbol: str = "voltage") -> dict[str, str]:
    lines = [f"SYMBOL {symbol} 0 0 R0", "SYMATTR InstName V1", f"SYMATTR Value {value}"]
    if value2:
        lines.append(f"SYMATTR Value2 {value2}")
    return import_asc(asc(*lines)).schematic.components[0].params


def test_dc_source() -> None:
    assert source("5")["dc"] == "5"
    assert source("DC 3.3")["dc"] == "3.3"
    assert source("DC 3.3")["waveform"] == "dc"


def test_pulse_source() -> None:
    params = source("PULSE(0 5 1m 1n 1n 5m 10m 3)")
    assert params["waveform"] == "pulse"
    assert [params[k] for k in ("v1", "v2", "delay", "rise", "fall", "width", "period")] == [
        "0", "5", "1m", "1n", "1n", "5m", "10m",
    ]  # fmt: skip


def test_sin_source_with_missing_arguments_keeps_the_defaults() -> None:
    params = source("SIN(0 1 50)")
    assert (params["waveform"], params["amplitude"], params["frequency"]) == ("sin", "1", "50")
    assert params["phase"] == "0"  # default of the library


def test_ltspice_sine_is_read_as_sin() -> None:
    # The LTspice editor writes SINE(...), not SIN(...).
    params = source("SINE(0 1 1k 0 0 0)")
    assert (params["waveform"], params["amplitude"], params["frequency"]) == ("sin", "1", "1k")


@pytest.mark.parametrize(
    ("value", "value2"),
    [
        ("PULSE(0 5 0 1n 1n 5m 10m)", "AC 1"),  # where LTspice writes it
        ("PULSE(0 5 0 1n 1n 5m 10m)", "AC 1 45"),  # with a phase
        ("AC 1 PULSE(0 5 0 1n 1n 5m 10m)", ""),  # typed before the waveform
        ("AC 1 0 PULSE(0 5 0 1n 1n 5m 10m)", ""),  # before, with a phase
    ],
)
def test_ac_spec_does_not_eat_the_waveform(value: str, value2: str) -> None:
    params = source(value, value2)
    assert (params["waveform"], params["v2"], params["period"]) == ("pulse", "5", "10m")


@pytest.mark.parametrize("value", ["AC 1 DC 5", "DC 5 AC 1 0", "5 AC 1"])
def test_ac_spec_keeps_the_dc_value(value: str) -> None:
    assert (source(value)["waveform"], source(value)["dc"]) == ("dc", "5")


def test_current_source_uses_i1_i2() -> None:
    params = source("PULSE(0 1m 0 1n 1n 1m 2m)", symbol="current")
    assert (params["i1"], params["i2"]) == ("0", "1m")


def test_unsupported_waveform_is_an_error() -> None:
    result = import_asc(asc("SYMBOL voltage 0 0 R0", "SYMATTR InstName V1",
                            "SYMATTR Value EXP(0 5 1m 1m 2m 1m)"))  # fmt: skip
    assert "EXP" in result.errors[0]


@pytest.mark.parametrize(
    ("value", "points"),
    [
        ("PWL(0 0 1m 5)", "0 0 1m 5"),
        ("pwl (0,0, 1ms,5V, 2m 5)", "0 0 1m 5 2m 5"),
        ("PWL(0 0 +1m 5 +500u 0)", "0 0 1m 5 1.5m 0"),  # LTspice's relative times
        ("PWL(0 0 300m 0 +100u 1 + 10m 1)", "0 0 300m 0 300.1m 1 310.1m 1"),
        ("PWL(0 0 1m 5) AC 1", "0 0 1m 5"),  # also the .ac input
    ],
)
def test_pwl_source(value: str, points: str) -> None:
    params = source(value)
    assert (params["waveform"], params["points"]) == ("pwl", points)


def test_pwl_current_source() -> None:
    assert source("PWL(0 0 1m 1m)", symbol="current")["points"] == "0 0 1m 1m"


def test_wrong_pwl_points_are_kept_for_the_checks() -> None:
    # Imported as written: the simulation then says, in French, which time is wrong.
    assert source("PWL(0 0 2m 5 1m 0)")["points"] == "0 0 2m 5 1m 0"
    assert source("PWL(0 0 1m)")["points"] == "0 0 1m"


@pytest.mark.parametrize(
    ("value", "waveform"),
    [
        ("PWL REPEAT FOREVER (0 0 1m 5) ENDREPEAT", "PWL REPEAT"),
        ("PWL file=ramp.txt", "PWL file=ramp.txt"),  # the file name keeps its case
        ("PWL TIME_SCALE_FACTOR=2 (0 0 1m 5)", "PWL TIME_SCALE_FACTOR=2"),
        ("PWL(0 0 1m 5) TIME_SCALE_FACTOR=2", "PWL … TIME_SCALE_FACTOR=2"),  # after the ()
        ("PWL(0 0 1m 5) Trigger=V(in)>1", "PWL … Trigger=V(in)>1"),
    ],
)
def test_pwl_options_are_not_taken(value: str, waveform: str) -> None:
    result = import_asc(asc("SYMBOL voltage 0 0 R0", "SYMATTR InstName V1",
                            f"SYMATTR Value {value}"))  # fmt: skip
    assert result.error_params[0] == {
        "variant": "unsupported_waveform",
        "name": "V1",
        "waveform": waveform,
    }


def test_micro_sign_becomes_u() -> None:
    result = import_asc(asc("SYMBOL cap 0 0 R0", "SYMATTR InstName C1", "SYMATTR Value 4.7µ"))
    assert result.schematic.components[0].params["capacitance"] == "4.7u"


def test_missing_value_uses_the_default() -> None:
    result = import_asc(asc("SYMBOL res 0 0 R0", "SYMATTR InstName R1"))
    assert result.schematic.components[0].params["resistance"] == "1k"
    assert "valeur par défaut" in result.warnings[0]


def test_unsupported_symbol_is_an_error() -> None:
    result = import_asc(asc("SYMBOL Misc\\NE555 0 0 R0", "SYMATTR InstName U1"))
    assert result.schematic.components == []
    assert "NE555" in result.errors[0] and "U1" in result.errors[0]


def test_unknown_orientation_is_an_error() -> None:
    result = import_asc(asc("SYMBOL res 0 0 R45", "SYMATTR InstName R1"))
    assert "R45" in result.errors[0]


@pytest.mark.parametrize(
    ("directive", "expected"),
    [
        (".op", OpAnalysis()),
        (".tran 5m", TranAnalysis(stop_time=0.005)),  # short LTspice form
        (".tran 1u 5m", TranAnalysis(stop_time=0.005)),
        (".tran 0 5m 0 10u", TranAnalysis(stop_time=0.005, max_step=1e-5)),
        (".tran 0 5m 0 10u startup", TranAnalysis(stop_time=0.005, max_step=1e-5)),
        (".dc V1 0 10 1", DcAnalysis(source_id="c1", start=0, stop=10, step=1)),
    ],
)
def test_analysis_directives(directive: str, expected: Analysis) -> None:
    text = asc("SYMBOL voltage 0 0 R0", "SYMATTR InstName V1", "SYMATTR Value 1",
               f"TEXT 0 0 Left 2 !{directive}")  # fmt: skip
    assert import_asc(text).analysis == expected


def test_ac_uses_the_source_marked_ac() -> None:
    text = asc("SYMBOL voltage 0 0 R0", "SYMATTR InstName V1", "SYMATTR Value 5",
               "SYMBOL voltage 0 0 R0", "SYMATTR InstName V2", "SYMATTR Value 0",
               "SYMATTR Value2 AC 1", "TEXT 0 0 Left 2 !.ac dec 10 1 1k")  # fmt: skip
    assert import_asc(text).analysis == AcAnalysis(
        input_source_id="c2", start_frequency=1, stop_frequency=1000, points_per_decade=10
    )


@pytest.mark.parametrize(
    ("sweep", "per_decade"),
    [
        ("dec 10 1 1k", 10),
        ("oct 10 1 1k", 33),  # 10 per octave = 10 x log2(10) = 33.2 per decade
        ("oct 1 1 1k", 3),
        ("lin 301 1 1k", 100),  # 301 points over 3 decades: 300 steps = 100 per decade
        ("lin 2 1 1k", 1),
    ],
)
def test_ac_octave_and_linear_sweeps_become_per_decade(sweep: str, per_decade: int) -> None:
    text = asc("SYMBOL voltage 0 0 R0", "SYMATTR InstName V1", "SYMATTR Value 0",
               "SYMATTR Value2 AC 1", f"TEXT 0 0 Left 2 !.ac {sweep}")  # fmt: skip
    result = import_asc(text)
    assert result.analysis == AcAnalysis(
        input_source_id="c1", start_frequency=1, stop_frequency=1000, points_per_decade=per_decade
    )
    converted = [w for w in result.warnings if "points par décade" in w]
    assert converted == ([] if sweep.startswith("dec") else [
        f"Analyse .ac « {sweep.rsplit(' ', 2)[0]} » : Psice compte les points par décade, elle "
        f"devient {per_decade} points par décade."
    ])  # fmt: skip


@pytest.mark.parametrize(
    ("directive", "analysis", "warning"),
    [
        (".dc lin V1 0 5 1", DcAnalysis(source_id="c1", start=0, stop=5, step=1), None),
        (".dc V1 0 5 1 V2 0 1 0.5", DcAnalysis(source_id="c1", start=0, stop=5, step=1),
         "seul le premier balayage (V1) est gardé"),
        (".dc TEMP -40 125 .1", None, "température"),
        (".dc dec V1 10u 10 10", None, "linéaire"),
    ],
)  # fmt: skip
def test_dc_sweeps(directive: str, analysis: DcAnalysis | None, warning: str | None) -> None:
    text = asc("SYMBOL voltage 0 0 R0", "SYMATTR InstName V1", "SYMATTR Value 1",
               f"TEXT 0 0 Left 2 !{directive}")  # fmt: skip
    result = import_asc(text)
    assert result.analysis == analysis
    found = [w for w in result.warnings if w.startswith("Analyse .dc")]
    assert [warning in w for w in found] == ([True] if warning else [])
    assert not any("pas pu être lue" in w for w in result.warnings)


@pytest.mark.parametrize(
    ("directive", "warning"),
    [
        (".ac list 1 10 100", "prises en charge"),  # dec, oct and lin only
        (".ac dec 10 1 1k", "AC"),  # no source has an AC amplitude
        (".ac dec ten 1 1k", "pas pu être lue"),
        (".ac dec 10 0 100k", "fréquence"),  # 0 Hz: would crash AcAnalysis (gt=0)
        (".ac dec 10 -1 100k", "fréquence"),
        (".ac dec 10 1k 10", "fréquence"),  # start after stop
        (".ac dec 0 1 1k", "point"),
        (".tran abc", "pas pu être lue"),
        (".dc V9 0 1 0.1", "pas pu être lue"),  # unknown source
        (".step param R 1k 10k 1k", "ignorée"),
        (".include models.lib", "ignorée"),  # never copied: the netlist only uses Psice data
    ],
)
def test_directive_warnings(directive: str, warning: str) -> None:
    text = asc("SYMBOL voltage 0 0 R0", "SYMATTR InstName V1", "SYMATTR Value 1",
               f"TEXT 0 0 Left 2 !{directive}")  # fmt: skip
    result = import_asc(text)
    assert result.analysis is None
    assert warning in result.warnings[-1]


def test_only_the_first_analysis_is_kept() -> None:
    result = import_asc(asc("TEXT 0 0 Left 2 !.op", "TEXT 0 0 Left 2 !.tran 1m"))
    assert result.analysis == OpAnalysis()
    assert "première" in result.warnings[0]


def test_diode_models_are_replaced_by_psice_models() -> None:
    lines = [
        "SYMBOL diode 0 0 R0", "SYMATTR InstName D1", "SYMATTR Value 1N914",
        "SYMBOL diode 0 0 R0", "SYMATTR InstName D2", "SYMATTR Value 1N4004",
        "SYMBOL zener 0 0 R0", "SYMATTR InstName D3", "SYMATTR Value BZX84C3V3",
        "SYMBOL led 0 0 R0", "SYMATTR InstName D4", "SYMATTR Value LXHL-GREEN",
    ]  # fmt: skip
    result = import_asc(asc(*lines))
    params = [c.params for c in result.schematic.components]
    assert params == [{"model": "D_SIGNAL"}, {"model": "D_RECT"}, {"vz": "3.3"},
                      {"model": "D_LED_GREEN"}]  # fmt: skip
    assert len(result.warnings) == 4


@pytest.mark.parametrize(
    ("value", "vz"),
    [
        ("BZX84C3V3", "3.3"),  # voltage in the name
        ("BZX84C12", "12"),
        ("BZX55C15", "15"),
        ("BZX84C2V4", "2.4"),
        ("Zen12V", "12"),
        ("ZD-12", "12"),  # no voltage found, but "12": the rule before #647
        # Names of LTspice's own library (standard.dio), a letter after the voltage.
        ("BZX84C6V2L", "6.2"),
        ("BZX84C15VLY", "15"),
        ("BZX84B8V2LY", "8.2"),
        ("EDZV12B", "12"),
        ("UDZV3_3B", "3.3"),
        ("KDZLV150", "150"),
        ("DFLZ33", "33"),
        ("MMBZ15VALY", "15"),
        ("RSA6_1J4", "6.1"),
    ],
)
def test_zener_named_with_its_voltage_gives_an_ideal_zener(value: str, vz: str) -> None:
    lines = ["SYMBOL zener 0 0 R0", "SYMATTR InstName D1", f"SYMATTR Value {value}"]
    result = import_asc(asc(*lines))
    component = result.schematic.components[0]
    assert (component.type, component.params) == ("zener_ideal", {"vz": vz})
    assert result.warnings == [
        f"D1 : la diode LTspice « {value} » devient une diode Zener idéale de {vz} V, "
        "la tension lue dans son nom."
    ]


@pytest.mark.parametrize(
    ("value", "directive"),
    [
        ("1N750", ""),  # no voltage in the name
        ("Zen0", ".model Zen0 D(Vrev=0)"),  # no usable voltage in the .model
    ],
)
def test_zener_without_a_known_voltage_gets_the_default_model(value: str, directive: str) -> None:
    lines = ["SYMBOL zener 0 0 R0", "SYMATTR InstName D1", f"SYMATTR Value {value}"]
    if directive:
        lines.append(f"TEXT 0 200 Left 2 !{directive}")
    result = import_asc(asc(*lines))
    component = result.schematic.components[0]
    assert (component.type, component.params) == ("zener", {"model": "D_Z5V1"})
    assert any(f"« {value} » est remplacé" in w for w in result.warnings)


@pytest.mark.parametrize(
    ("name", "voltage"),
    [
        ("BZX84C6V2L", 6.2), ("BZX84B8V2LY", 8.2), ("BZX84C27VLY", 27), ("BZX55C15", 15),
        ("EDZV6_2B", 6.2), ("TDZV16", 16), ("KDZLV130", 130), ("DFLZ33", 33), ("FTZ30E", 30),
        ("UMZ6_8EN", 6.8), ("MMBZ27VCLY", 27), ("RSA6_1J4", 6.1), ("3V3", 3.3), ("Zen12V", 12),
        ("1N5373B", None), ("D", None),
    ],
)  # fmt: skip
def test_zener_voltage_is_read_in_the_name(name: str, voltage: float | None) -> None:
    assert _zener_voltage(name) == voltage


@pytest.mark.parametrize(
    ("symbol", "value", "directive", "vz"),
    [
        # Osci_MFB_6V.asc: a plain diode symbol, LTspice's ideal diode with Vrev.
        ("diode", "Zen_Ideal", ".model Zen_Ideal D(Ron=1m Roff=1Meg Vfwd=0.7 Vrev=2V)", "2"),
        ("schottky", "Zen_Ideal", ".model Zen_Ideal D(Ron=1m Vfwd=0.3 Vrev=4.7)", "4.7"),
        ("zener", "Zen_Ideal", ".model Zen_Ideal D(Ron=1m Roff=1Meg Vfwd=0.7 Vrev=12)", "12"),
        ("zener", "MyZener", ".model MyZener D(Is=1n BV=14.5 IBV=5m)", "14.5"),
        ("zener", "HighZ", ".model HighZ D(BV=75)", "75"),  # drawn as a Zener: no limit
    ],
)  # fmt: skip
def test_model_of_the_file_with_a_breakdown_gives_an_ideal_zener(
    symbol: str, value: str, directive: str, vz: str
) -> None:
    lines = [f"SYMBOL {symbol} 0 0 R90", "SYMATTR InstName D1", f"SYMATTR Value {value}"]
    result = import_asc(asc(*lines, f"TEXT 0 200 Left 2 !{directive}"))
    component = result.schematic.components[0]
    assert (component.type, component.name, component.params) == ("zener_ideal", "D1", {"vz": vz})
    # One message: the .model directive is used, not ignored.
    assert len(result.warnings) == 1
    assert f"Zener idéale de {vz} V" in result.warnings[0]


@pytest.mark.parametrize(
    ("symbol", "value", "directive", "model"),
    [
        ("diode", "MyD", ".model MyD D(Is=1n Rs=1)", "D_SIGNAL"),  # no breakdown
        ("diode", "MyD", ".model MyD D(Is=1n BV=100)", "D_SIGNAL"),  # an ordinary diode's
        ("diode", "1N4148", ".model 1N4148 D(Is=2.5n BV=10)", "D1N4148"),  # in the library
        # A SPICE BV= alone, drawn as a diode: a rectifier or a Schottky, not a Zener.
        ("diode", "MyRect", ".model MyRect D(Is=10n Rs=0.02 BV=30 IBV=5u)", "D_RECT"),
        ("schottky", "MBR", ".model MBR D(Is=1u Rs=0.05 N=1.05 BV=40 IBV=1m)", None),
        ("diode", "BigZ", ".model BigZ D(Ron=1m Vfwd=0.7 Vrev=75)", None),  # above 50 V
    ],
)  # fmt: skip
def test_diode_without_zener_breakdown_stays_a_diode(
    symbol: str, value: str, directive: str, model: str | None
) -> None:
    lines = [f"SYMBOL {symbol} 0 0 R90", "SYMATTR InstName D1", f"SYMATTR Value {value}"]
    result = import_asc(asc(*lines, f"TEXT 0 200 Left 2 !{directive}"))
    component = result.schematic.components[0]
    assert component.type == "diode"
    if model is not None:
        assert component.params["model"] == model
    assert not any("Zener idéale" in w for w in result.warnings)


def test_psice_model_name_is_kept_without_warning() -> None:
    result = import_asc(asc("SYMBOL diode 0 0 R0", "SYMATTR InstName D1",
                            "SYMATTR Value D_RECT"))  # fmt: skip
    assert result.schematic.components[0].params["model"] == "D_RECT"
    assert result.warnings == []


# --- Golden tests: an .asc of each reference circuit gives exactly its netlist ----------------


def read(circuit: str, name: str) -> str:
    return (FIXTURES_DIR / circuit / name).read_text("utf-8")


def test_there_are_asc_examples() -> None:
    assert len(ASC_CIRCUITS) >= 3  # acceptance criterion of #110


@pytest.mark.parametrize("circuit", ASC_CIRCUITS)
def test_asc_gives_the_reference_netlist(circuit: str) -> None:
    reference = Schematic.model_validate_json(read(circuit, "schematic.json"))
    result = import_asc((FIXTURES_DIR / circuit / "circuit.asc").read_bytes(), reference.title)

    assert result.errors == []
    assert result.analysis == TypeAdapter(Analysis).validate_json(read(circuit, "analysis.json"))
    netlist = generate_netlist(result.schematic, result.analysis)
    assert netlist.errors == []
    assert netlist.netlist == read(circuit, "netlist.cir")


def has_ngspice() -> bool:
    try:
        locate_ngspice()
    except NgspiceNotFoundError:
        return False
    return True


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
@pytest.mark.parametrize("circuit", ASC_CIRCUITS)
def test_imported_asc_simulates(circuit: str) -> None:
    # Acceptance criterion of #110: the imported circuits simulate.
    result = import_asc((FIXTURES_DIR / circuit / "circuit.asc").read_bytes())
    assert result.analysis is not None
    simulation = run_simulation(
        generate_netlist(result.schematic, result.analysis), result.analysis
    )
    assert simulation.errors == []
    assert simulation.traces


# --- Real files saved by LTspice (Sallen-Key filters of a lab, provided by Damien) ------------

LTSPICE_DIR = Path(__file__).parent / "ltspice"
REAL_FILES = sorted(LTSPICE_DIR.glob("*.asc"))


def pins_of(component_type: str) -> list[str]:
    from app.importers.asc_symbols import REAL_OPAMP, SYMBOLS

    definitions = [*SYMBOLS.values(), REAL_OPAMP]
    if component_type in ("ground", "label"):
        return ["1"]
    definition = next(d for d in definitions if d.psice_type == component_type)
    return [pin for pin, _, _ in definition.pins]


def test_there_are_real_ltspice_files() -> None:
    assert len(REAL_FILES) >= 3  # acceptance criterion of #110: 3 real LTspice circuits


@pytest.mark.parametrize("path", REAL_FILES, ids=lambda p: p.stem)
def test_real_file_imports_without_error(path: Path) -> None:
    result = import_asc(path.read_bytes())
    assert result.errors == []
    assert result.analysis is not None


@pytest.mark.parametrize("path", REAL_FILES, ids=lambda p: p.stem)
def test_real_file_every_pin_is_connected(path: Path) -> None:
    # The strongest check of the pin positions: in a real LTspice file every wire ends on a
    # pin, so if one position were wrong, that pin would be left alone.
    schematic = import_asc(path.read_bytes()).schematic
    connected = {
        (end.comp, end.pin)
        for wire in schematic.wires
        for end in (wire.from_, wire.to)
        if isinstance(end, PinEnd)
    }
    alone = [
        (c.name or c.type, pin)
        for c in schematic.components
        for pin in pins_of(c.type)
        if (c.id, pin) not in connected
    ]
    assert alone == []


def test_real_step_response_ideal_opamps() -> None:
    result = import_asc((LTSPICE_DIR / "simu_indicielle_ideale.asc").read_bytes())
    types = [c.type for c in result.schematic.components]
    assert types.count("opamp") == 2
    assert types.count("resistor") == 5 and types.count("capacitor") == 5
    assert result.analysis == TranAnalysis(stop_time=1e-3, max_step=1e-8)
    assert any(".lib opamp.sub" in w for w in result.warnings)  # never copied
    # L1 has Rser=1m: the 1 mOhm Psice already puts in every inductor (#392), no warning.
    assert not any("Rser" in w for w in result.warnings)


def test_real_supply_labels_stay_apart() -> None:
    # "+15" and "-15" must not become the same node (that would short the supplies).
    result = import_asc((LTSPICE_DIR / "simu_indicielle_LT1055.asc").read_bytes())
    nets = {c.params["net"] for c in result.schematic.components if c.type == "label"}
    assert {"+15", "-15", "OUT_P", "OUT_A1", "OUT_A2"} <= nets
    assert not any(p["variant"] == "node_renamed" for p in result.warning_params)
    assert sum(c.type == "opamp_real" for c in result.schematic.components) == 2
    # The library has the LT1055 (#636): the real model is kept, without a warning.
    assert {c.params["model"] for c in result.schematic.components if c.type == "opamp_real"} == {
        "LT1055"
    }
    assert not any("OA_GENERIC" in w for w in result.warnings)
    batteries = [c for c in result.schematic.components if c.name in ("V4", "V5")]
    assert [b.params["dc"] for b in batteries] == ["15", "15"]


def test_real_bode_file() -> None:
    result = import_asc((LTSPICE_DIR / "simu_bode_LT1055_measured_components.asc").read_bytes())
    assert result.analysis == AcAnalysis(
        input_source_id="c4", start_frequency=100, stop_frequency=40e3, points_per_decade=1000
    )
    v1 = next(c for c in result.schematic.components if c.name == "V1")
    assert v1.params["dc"] == "0"  # Value "" in the file
    # V1, V2 and V3 have "AC 1": the warning says which one is the input.
    assert any("(V1, V2, V3)" in w and "V1 sert d'entrée" in w for w in result.warnings)


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_real_step_response_simulates() -> None:
    from app.netlist.library import get_library

    if "opamp" not in get_library():
        pytest.skip("op-amps come with PR #139")
    result = import_asc((LTSPICE_DIR / "simu_indicielle_ideale.asc").read_bytes())
    assert result.analysis == TranAnalysis(stop_time=1e-3, max_step=1e-8)
    # The file asks for a 10 ns step: 100 000 points x 25 traces is a ~65 MiB rawfile, over
    # the engine limit (MAX_RAWFILE_BYTES). A 1 us step is enough to see the output settle.
    analysis = TranAnalysis(stop_time=1e-3, max_step=1e-6)
    netlist = generate_netlist(result.schematic, analysis)
    assert netlist.errors == []
    simulation = run_simulation(netlist, analysis)
    assert simulation.errors == []
    # Unity-gain Sallen-Key low-pass: after the 1 V step, the output settles at 1 V.
    out = next(t for t in simulation.traces if t.name.lower() == "v(out_a1)").values
    assert out[-1] == pytest.approx(1, abs=0.05)


def test_opamp_names_are_kept() -> None:
    # LTspice calls op-amps U1, U2: Psice keeps these names, the netlist writes XU1 (#417).
    result = import_asc((LTSPICE_DIR / "simu_indicielle_ideale.asc").read_bytes())
    names = [c.name for c in result.schematic.components if c.type == "opamp"]
    assert names == ["U1", "U2"]
    assert not any("renommé" in w for w in result.warnings)


def test_renamed_component_stays_unique() -> None:
    opamp = r"SYMBOL OpAmps\opamp 0 0 R0"
    lines = ["SYMBOL res 0 0 R0", "SYMATTR InstName RXU1", opamp, "SYMATTR InstName U1",
             opamp, "SYMATTR InstName XU1", opamp, "SYMATTR InstName U1",
             "SYMBOL res 0 0 R0", "SYMATTR InstName U1"]  # fmt: skip
    result = import_asc(asc(*lines))
    names = [c.name for c in result.schematic.components]
    # XU1 would be the netlist name of U1, and the second U1 that of the first: renamed. The
    # resistor U1 becomes RU1 (a resistor's name starts with R).
    assert names == ["RXU1", "U1", "XU1_2", "U1_3", "RU1"]  # U1_2 would be XU1_2 too
    assert "XU1 est renommé XU1_2 : un autre composant porte déjà ce nom dans la netlist." in (
        result.warnings
    )


def test_opamp_name_only_clashes_with_netlist_names() -> None:
    # The op-amp XR1 stays XR1 in the netlist, the resistor R1 stays R1: no clash, no rename.
    lines = ["SYMBOL res 0 0 R0", "SYMATTR InstName R1",
             r"SYMBOL OpAmps\opamp 0 0 R0", "SYMATTR InstName XR1"]  # fmt: skip
    result = import_asc(asc(*lines))
    assert [c.name for c in result.schematic.components] == ["R1", "XR1"]
    assert not any("renommé" in w for w in result.warnings)


def _opamp_nets(symbol: str, pins: dict[str, tuple[int, int]]) -> tuple[dict[str, str], AscImport]:
    """Import one op-amp with a label on each pin: the net each Psice pin gets."""
    lines = [rf"SYMBOL OpAmps\{symbol} 0 0 R0", "SYMATTR InstName U1"]
    lines += [f"FLAG {x} {y} {net}" for net, (x, y) in pins.items()]
    result = import_asc(asc(*lines))
    (part,) = [c for c in result.schematic.components if c.type == "opamp_real"]
    nodes = build_nodes(result.schematic, get_library())
    return {p: nodes.pin_node[part.id, p] for p in ("+", "-", "out", "V+", "V-")}, result


@pytest.mark.parametrize(
    ("symbol", "pins"),
    [
        ("UniversalOpamp2", [(-32, 16), (-32, -16), (32, 0), (0, -32), (0, 32)]),
        ("LT1195", [(-32, 16), (-32, -16), (32, 0), (-16, -32), (-16, 32)]),
        ("LT1784", [(-32, 32), (-32, -32), (112, 0), (0, -80), (0, 80)]),
        ("LT1207", [(-32, 80), (-32, 48), (32, 64), (0, 32), (-16, 96)]),
    ],
)
def test_opamps_drawn_otherwise_are_connected(symbol: str, pins: list[tuple[int, int]]) -> None:
    names = ("inp", "inn", "res", "vcc", "vee")
    nets, result = _opamp_nets(symbol, dict(zip(names, pins, strict=True)))
    assert tuple(nets.values()) == names
    assert not {w["variant"] for w in result.warning_params} & {"opamp_pinout", "opamp_extra_pin"}


@pytest.mark.parametrize(
    ("symbol", "nets", "pins", "count", "text"),
    [
        ("LT1195", {"stop": (16, 32)}, "SHDN", 1, "n'a pas la broche SHDN de LTspice"),
        (
            "LM108A",
            {"c1": (-16, 32), "c2": (0, 32)},
            "COMP1, COMP2",
            2,
            "n'a pas les broches COMP1, COMP2 de LTspice",
        ),
    ],
)
def test_extra_pins_of_an_opamp_are_said_when_they_are_used(
    symbol: str, nets: dict[str, tuple[int, int]], pins: str, count: int, text: str
) -> None:
    _, result = _opamp_nets(symbol, nets)
    (warning,) = [w for w in result.warning_params if w["variant"] == "opamp_extra_pin"]
    assert warning == {"variant": "opamp_extra_pin", "name": "U1", "pins": pins, "count": count}
    assert any(text in w for w in result.warnings)


def test_component_that_is_not_an_opamp_is_explained() -> None:
    # LT1167 is an instrumentation amplifier: its pins are elsewhere, and it has more of them.
    _, result = _opamp_nets("LT1167", {"a": (-128, 32), "b": (-128, -32), "c": (128, 32)})
    (warning,) = [w for w in result.warnings if "brochage" in w]
    assert warning.startswith("U1 : les broches +, -, out, V+, V- ne sont reliées à rien.")
    assert r"« OpAmps\LT1167 »" in warning


def test_real_opamp_with_one_pin_beside_its_wire() -> None:
    pins = {"a": (-32, 80), "b": (-32, 48), "c": (32, 64), "d": (0, 32), "e": (-16, 96)}
    _, result = _opamp_nets("LT1055", pins)
    (warning,) = [w for w in result.warnings if "brochage" in w]
    assert warning.startswith("U1 : la broche V- n'est reliée à rien.")


def test_real_opamp_wired_on_every_pin_has_no_pinout_warning() -> None:
    lines = [r"SYMBOL OpAmps\LT1055 0 0 R0", "SYMATTR InstName U1"]
    lines += [f"FLAG {x} {y} n{i}" for i, (x, y) in enumerate([(-32, 80), (-32, 48), (32, 64),
                                                               (0, 32), (0, 96)])]  # fmt: skip
    assert not any("brochage" in w for w in import_asc(asc(*lines)).warnings)


def test_real_ltspice_files_have_no_pinout_warning() -> None:
    result = import_asc((LTSPICE_DIR / "simu_indicielle_LT1055.asc").read_bytes())
    assert not any("brochage" in w for w in result.warnings)


# --- Transistors and LED colours ---------------------------------------------------------------


def test_transistors_are_imported_with_the_generic_models() -> None:
    lines = [
        "SYMBOL npn 0 0 R0", "SYMATTR InstName Q1", "SYMATTR Value 2N3904",
        "SYMBOL pnp 200 0 R0", "SYMATTR InstName Q2", "SYMATTR Value Q_PNP_GP",
        "SYMBOL nmos 400 0 R0", "SYMATTR InstName M1", "SYMATTR Value BSS123",
        "SYMBOL npn2 600 0 R0", "SYMATTR InstName T1",
        "SYMBOL npn3 800 0 R0", "SYMATTR InstName Q3",
    ]  # fmt: skip
    result = import_asc(asc(*lines))
    parts = [(c.type, c.name, c.params["model"]) for c in result.schematic.components]
    assert parts == [
        ("npn", "Q1", "Q_NPN_GP"),
        ("pnp", "Q2", "Q_PNP_GP"),
        ("nmos", "M1", "M_NMOS_GP"),
        ("npn", "QT1", "Q_NPN_GP"),
        ("npn", "Q3", "Q_NPN_GP"),
    ]
    assert result.errors == []
    assert "Q1 : le modèle LTspice « 2N3904 » est remplacé" in result.warnings[0]
    assert not any(w.startswith("Q2") for w in result.warnings)  # already the Psice model


def test_pmos_is_imported_turned_over() -> None:
    # Drain at the top in LTspice (same outline as nmos), source at the top in Psice.
    result = import_asc(asc("SYMBOL pmos 0 0 R0", "SYMATTR InstName M1", "SYMATTR Value FDC6306P",
                            "SYMBOL pmos 200 0 R0", "SYMATTR InstName M2",
                            "SYMATTR Value M_PMOS_GP"))  # fmt: skip
    parts = [(c.type, c.name, c.params["model"], c.rotation, c.mirror)
             for c in result.schematic.components]  # fmt: skip
    assert parts == [("pmos", "M1", "M_PMOS_GP", 180, True), ("pmos", "M2", "M_PMOS_GP", 180, True)]
    assert result.errors == []
    assert [w for w in result.warnings if "FDC6306P" in w]  # generic model: said
    assert not any(w.startswith("M2") for w in result.warnings)


# --- Real parts of the library (#636) -----------------------------------------------------------


@pytest.mark.parametrize(
    ("psice_type", "ltspice_name", "model", "exact"),
    [
        ("opamp_real", "LT1055", "LT1055", True),
        ("opamp_real", "lm358", "LM358", True),
        ("diode", "1N4148", "D1N4148", True),  # the SPICE letter of Psice in front
        ("diode", "D1N4148", "D1N4148", True),
        ("npn", "2N2222A", "Q2N2222A", True),
        ("npn", "BC337-40", "QBC337_40", True),  # punctuation ignored
        ("npn", "2N2222", "Q2N2222A", False),  # one grade letter less
        ("npn", "BC547", "QBC547B", False),
        ("zener", "1N4728", "D1N4728A", False),
        ("nmos", "IRF540", "MIRF540N", False),
    ],
)
def test_library_model_is_found(
    psice_type: str, ltspice_name: str, model: str, exact: bool
) -> None:
    assert _library_model(psice_type, ltspice_name) == _Match(model, exact)


@pytest.mark.parametrize(
    ("psice_type", "ltspice_name"),
    [
        ("npn", "2N3904"),  # not in the library
        ("nmos", "2N7002"),  # one digit apart from M2N7000: another part
        ("npn", "BC337"),  # BC337-40 is two characters more
        ("diode", ""),
        ("opamp_real", "LT1001"),
    ],
)
def test_unknown_parts_have_no_library_model(psice_type: str, ltspice_name: str) -> None:
    assert _library_model(psice_type, ltspice_name) is None


def test_real_parts_keep_their_library_model() -> None:
    lines = [
        "SYMBOL LT1055 0 0 R0", "SYMATTR InstName U1",  # written without OpAmps\
        r"SYMBOL OpAmps\AD820 200 0 R0", "SYMATTR InstName U2",
        r"SYMBOL OpAmps\opamp2 400 0 R0", "SYMATTR InstName U3", "SYMATTR Value OP07",
        "SYMBOL diode 600 0 R0", "SYMATTR InstName D1", "SYMATTR Value 1N4148",
        "SYMBOL npn 800 0 R0", "SYMATTR InstName Q1", "SYMATTR Value 2N2222",
        "SYMBOL pnp 1000 0 R0", "SYMATTR InstName Q2", "SYMATTR Value BC557B",
    ]  # fmt: skip
    result = import_asc(asc(*lines))
    parts = [(c.type, c.name, c.params["model"]) for c in result.schematic.components]
    assert parts == [
        ("opamp_real", "U1", "LT1055"),
        ("opamp_real", "U2", "AD820"),
        ("opamp_real", "U3", "OP07"),
        ("diode", "D1", "D1N4148"),
        ("npn", "Q1", "Q2N2222A"),
        ("pnp", "Q2", "QBC557B"),
    ]
    # Only the close variant is said; the other parts are exactly the library ones.
    notes = [w for w in result.warnings if "modèle" in w]
    assert notes == [
        "Q1 : le modèle LTspice « 2N2222 » est remplacé par le modèle Psice le plus proche, "
        "Q2N2222A."
    ]
    assert {"variant": "model_closest", "name": "Q1", "ltspice_model": "2N2222",
            "model": "Q2N2222A"} in result.warning_params  # fmt: skip


def test_lt1011_comparator_is_not_taken_for_an_op_amp() -> None:
    # LT1011 is in the library, but its comparator symbol has GND, BAL and STROBE pins too.
    result = import_asc(asc(r"SYMBOL Comparators\LT1011 0 0 R0", "SYMATTR InstName U1",
                            "SYMBOL LT1011 200 0 R0", "SYMATTR InstName U2"))  # fmt: skip
    assert result.schematic.components == []
    assert len(result.errors) == 2
    assert "n'est pas pris en charge" in result.errors[0]


@pytest.mark.parametrize(
    ("symbol", "flags"),
    [
        # Pins of Comparators\LT1018.asy at R0 (#740).
        (r"Comparators\LT1018 0 0 R0",
         {"+": (-32, 16), "-": (-32, -16), "out": (32, 0), "V+": (0, -32), "V-": (0, 32)}),
        # Written without its folder, LTspice still draws the comparator.
        ("LT1018 0 0 R90",
         {"+": (-16, -32), "-": (16, -32), "out": (0, 32), "V+": (32, 0), "V-": (-32, 0)}),
        # The Schmitt trigger of a student's schematic (TP7), as LTspice wires it.
        (r"Comparators\LT1018 480 240 M180",
         {"+": (448, 224), "-": (448, 256), "out": (512, 240), "V+": (480, 272),
          "V-": (480, 208)}),
    ],
)  # fmt: skip
def test_lt1018_comparator_is_imported(symbol: str, flags: dict[str, tuple[int, int]]) -> None:
    names = {"+": "inp", "-": "inn", "out": "out", "V+": "vp", "V-": "vn"}
    lines = [f"SYMBOL {symbol}", "SYMATTR InstName U1"]
    lines += [f"FLAG {x} {y} {names[pin]}" for pin, (x, y) in flags.items()]
    result = import_asc(asc(*lines))
    assert result.errors == [] and result.warnings == []
    comps = {c.id: c for c in result.schematic.components}
    (comparator,) = [c for c in comps.values() if c.type == "opamp_real"]
    assert comparator.name == "U1" and comparator.params["model"] == "LT1018"
    nets = {}
    for wire in result.schematic.wires:
        pin, label = sorted(ends(wire), key=lambda e: comps[e[0]].type == "label")
        nets[pin[1]] = comps[label[0]].params["net"]
    assert nets == names


def test_pnp_is_turned_over() -> None:
    # Collector at the top in LTspice, at the bottom in Psice: drawn upside down.
    result = import_asc(asc("SYMBOL pnp 0 0 R0", "SYMATTR InstName Q1",
                            "SYMBOL pnp 200 0 M90", "SYMATTR InstName Q2"))  # fmt: skip
    turns = [(c.rotation, c.mirror) for c in result.schematic.components]
    assert turns == [(180, True), (90, False)]


@pytest.mark.parametrize(
    ("symbol", "flags"),
    [
        # Pin positions as `LTspice.exe -netlist` connects them (M90: turned, then mirrored).
        ("npn 0 0 M90", {"c": (0, 64), "b": (48, 0), "e": (96, 64)}),
        ("pnp 0 0 R90", {"c": (0, 64), "b": (-48, 0), "e": (-96, 64)}),
        ("nmos 0 0 M270", {"d": (0, -48), "g": (-80, 0), "s": (-96, -48)}),
        ("pmos 0 0 R90", {"d": (0, 48), "g": (-80, 0), "s": (-96, 48)}),
    ],
)
def test_transistor_pins_are_where_ltspice_puts_them(
    symbol: str, flags: dict[str, tuple[int, int]]
) -> None:
    lines = [f"SYMBOL {symbol}", "SYMATTR InstName X1"]
    lines += [f"FLAG {x} {y} {net}" for net, (x, y) in flags.items()]
    result = import_asc(asc(*lines))
    comps = {c.id: c for c in result.schematic.components}
    nets = {}
    for wire in result.schematic.wires:
        pin, label = sorted(ends(wire), key=lambda e: comps[e[0]].type == "label")
        nets[pin[1].lower()] = comps[label[0]].params["net"]
    assert nets == {net: net for net in flags}


def test_led_colours() -> None:
    values = ["LXHL-YELLOW", "QTLP690C-BLUE", "NSPW500BS (white)", "LXHL-RED", "LED-VERT"]
    lines = [f"SYMBOL led {i * 100} 0 R0\nSYMATTR InstName D{i}\nSYMATTR Value {v}"
             for i, v in enumerate(values)]  # fmt: skip
    models = [c.params["model"] for c in import_asc(asc(*lines)).schematic.components]
    assert models == ["D_LED_YELLOW", "D_LED_BLUE", "D_LED_WHITE", "D_LED_RED", "D_LED_GREEN"]


COMMON_EMITTER = [
    # V1 = 12 V; RB = 470k from vcc to the base; RC = 1k from vcc to the collector.
    "SYMBOL voltage 0 0 R0", "SYMATTR InstName V1", "SYMATTR Value 12",
    "FLAG 0 16 vcc", "FLAG 0 96 0",
    "SYMBOL res 200 0 R0", "SYMATTR InstName RB", "SYMATTR Value 470k",
    "FLAG 216 16 vcc", "FLAG 216 96 b",
    "SYMBOL res 600 0 R0", "SYMATTR InstName RC", "SYMATTR Value 1k",
    "FLAG 616 16 vcc", "FLAG 616 96 c",
    "SYMBOL npn 400 0 R0", "SYMATTR InstName Q1", "SYMATTR Value 2N3904",
    "FLAG 464 0 c", "FLAG 400 48 b", "FLAG 464 96 0",
    "TEXT 0 200 Left 2 !.op",
]  # fmt: skip


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_imported_common_emitter_simulates() -> None:
    result = import_asc(asc(*COMMON_EMITTER))
    assert result.errors == [] and result.analysis is not None
    netlist = generate_netlist(result.schematic, result.analysis)
    assert netlist.errors == []
    simulation = run_simulation(netlist, result.analysis)
    assert simulation.errors == []
    voltages = {t.net: t.values[0] for t in simulation.traces if t.kind == "voltage"}
    assert voltages["b"] == pytest.approx(0.7, abs=0.15)  # base-emitter junction
    assert 1 < voltages["c"] < 11.5  # the transistor conducts, not saturated


# --- Labels joined by LTspice ------------------------------------------------------------------

DIVIDER = ["WIRE 0 16 160 16", "SYMBOL voltage 0 0 R0", "SYMATTR InstName V1",
           "SYMATTR Value 5", "SYMBOL res 144 0 R0", "SYMATTR InstName R1",
           "SYMATTR Value 1k", "FLAG 0 96 0", "FLAG 160 96 0",
           "TEXT 0 200 Left 2 !.op"]  # fmt: skip


def test_labels_on_one_node_keep_the_first_name() -> None:
    # LTspice makes one node of Zeta and alpha; a third label "alpha" far away is that node too.
    result = import_asc(asc(*DIVIDER, "FLAG 160 16 Zeta", "FLAG 80 16 alpha",
                            "FLAG 400 400 alpha"))  # fmt: skip
    nets = [c.params["net"] for c in result.schematic.components if c.type == "label"]
    assert nets == ["Zeta", "Zeta", "Zeta"]
    assert "Les étiquettes « Zeta », « alpha » sont sur le même nœud" in result.warnings[-1]
    netlist = generate_netlist(result.schematic, OpAnalysis())
    assert "LABEL_CONFLICT" not in [e.code for e in netlist.errors]


def test_joined_labels_simulate_as_in_ltspice() -> None:
    result = import_asc(asc(*DIVIDER, "FLAG 160 16 Zeta", "FLAG 80 16 alpha"))
    netlist = generate_netlist(result.schematic, OpAnalysis())
    assert netlist.errors == []
    assert "V1 Zeta 0" in netlist.netlist


def test_label_on_the_ground_becomes_a_ground() -> None:
    result = import_asc(asc(*DIVIDER, "FLAG 0 16 out", "FLAG 160 96 Vee"))
    types = [(c.type, c.params) for c in result.schematic.components]
    assert ("label", {"net": "out", "direction": "auto"}) in types
    assert ("ground", {}) in types and not any(p.get("net") == "Vee" for _, p in types)
    assert "Étiquette « Vee » reliée à la masse : LTspice appelle ce nœud 0" in " ".join(
        result.warnings
    )
    netlist = generate_netlist(result.schematic, OpAnalysis())
    assert netlist.errors == []


def test_labels_alone_on_their_node_are_unchanged() -> None:
    result = import_asc(asc(*DIVIDER, "FLAG 160 16 out"))
    assert [c.params for c in result.schematic.components if c.type == "label"] == [
        {"net": "out", "direction": "auto"}
    ]
    assert not any("même nœud" in w or "masse" in w for w in result.warnings)


@pytest.mark.parametrize(
    ("spice_line", "warnings"),
    [
        ("Rser=1m", []),  # LTspice's default = what Psice writes (#392)
        ("rser=0.001", []),
        ("Rser=1m Rpar=10k", ["« Rpar=10k » sont ignorés"]),
        ("Rser=10", ["« Rser=10 » est remplacée par 1 mΩ"]),
        ("Rser=1mΩ", []),  # the unit is allowed, as in a value
        ("Rser=abc", ["« Rser=abc » est remplacée par 1 mΩ"]),
        ("Rser=0 Cpar=1p", ["« Rser=0 » est remplacée", "« Cpar=1p » sont ignorés"]),
    ],
)
def test_inductor_series_resistance(spice_line: str, warnings: list[str]) -> None:
    result = import_asc(asc("SYMBOL ind 0 0 R0", "SYMATTR InstName L1", "SYMATTR Value 10m",
                            f"SYMATTR SpiceLine {spice_line}"))  # fmt: skip
    assert len(result.warnings) == len(warnings)
    for expected in warnings:
        assert any(expected in w for w in result.warnings), expected
    assert result.schematic.components[0].params["inductance"] == "10m"


def test_spice_line_of_other_components_is_still_reported() -> None:
    result = import_asc(asc("SYMBOL cap 0 0 R0", "SYMATTR InstName C1", "SYMATTR Value 1u",
                            "SYMATTR SpiceLine Rser=1m"))  # fmt: skip
    assert any("« Rser=1m » sont ignorés" in w for w in result.warnings)


# --- .tf and .noise (#609, #610) ----------------------------------------------------------------

# A divider: V1 on 'in', R1 from 'in' to 'out', R2 from 'out' to the ground, flags on each node.
TF_DIVIDER = (
    "SYMBOL voltage 0 0 R0", "SYMATTR InstName V1", "SYMATTR Value 10",
    "SYMBOL res 96 -16 R0", "SYMATTR InstName R1", "SYMATTR Value 1k",
    "SYMBOL res 96 96 R0", "SYMATTR InstName R2", "SYMATTR Value 1k",
    "WIRE 0 16 112 0", "WIRE 112 80 112 112",
    "FLAG 0 96 0", "FLAG 112 192 0", "FLAG 112 0 in", "FLAG 112 96 out",
)  # fmt: skip


def divider(directive: str, *extra: str, out: str | None = "out") -> AscImport:
    """TF_DIVIDER with `directive`, `extra` lines, and its middle flag called `out` (None: no
    flag, the node gets no name)."""
    lines = [
        line if line != "FLAG 112 96 out" else f"FLAG 112 96 {out}"
        for line in TF_DIVIDER
        if out is not None or line != "FLAG 112 96 out"
    ]
    return import_asc(asc(*lines, *extra, f"TEXT 0 0 Left 2 !{directive}"))


def node_of(result: AscImport, pin: PinTarget | None) -> str:
    assert pin is not None
    nodes = build_nodes(result.schematic, get_library())
    return nodes.pin_node[(pin.comp, pin.pin)]


def test_tf_gives_a_pin_on_the_output_node() -> None:
    result = divider(".tf V(out) V1")
    analysis = result.analysis
    assert isinstance(analysis, TfAnalysis)
    assert analysis.input_source_id == "c1" and analysis.output_ref_pin is None
    assert node_of(result, analysis.output_pin) == "out"
    assert not any(w.startswith("La directive") for w in result.warnings)


def test_tf_with_a_reference_and_a_current_output() -> None:
    result = divider(".tf v( out , in ) V1")
    assert isinstance(result.analysis, TfAnalysis)
    assert node_of(result, result.analysis.output_ref_pin) == "in"
    current = divider(".tf I(V1) V1").analysis
    assert current == TfAnalysis(input_source_id="c1", output_source_id="c1")


@pytest.mark.parametrize("directive", [".tf V(out,0) V1", ".tf V( out , GND ) V1"])
def test_ground_as_reference_is_no_reference(directive: str) -> None:
    result = divider(directive)
    assert isinstance(result.analysis, TfAnalysis)
    assert result.analysis.output_ref_pin is None
    assert node_of(result, result.analysis.output_pin) == "out"


@pytest.mark.parametrize(
    ("name", "node"), [("+out", "+out"), ("V-out", "V-out"), ("out$", "out_"), ("n1", "N_n1")]
)
def test_tf_finds_a_label_by_its_ltspice_name(name: str, node: str) -> None:
    """The directive keeps the LTspice name: found through the label, not the Psice node name
    (and a real label 'n1' is never confused with a node Psice numbered itself)."""
    result = divider(f".tf V({name}) V1", out=name)
    assert isinstance(result.analysis, TfAnalysis)
    assert node_of(result, result.analysis.output_pin) == node


def test_tf_finds_a_label_merged_into_another() -> None:
    result = divider(".tf V(b) V1", "FLAG 112 112 b")  # on the wire of 'out': Psice keeps 'out'
    assert any("Psice garde le nom « out »" in w for w in result.warnings)
    assert isinstance(result.analysis, TfAnalysis)
    assert node_of(result, result.analysis.output_pin) == "out"
    same = divider(".tf V(out,b) V1", "FLAG 112 112 b")  # one node: its own reference
    assert same.analysis is None


def test_tf_never_finds_a_node_psice_numbered() -> None:
    """Without its flag, the middle node is 'n1' for Psice: LTspice's 'n1' is another node."""
    result = divider(".tf V(n1) V1", out=None)
    assert result.analysis is None
    assert "La directive « .tf V(n1) V1 » n'a pas pu être lue." in result.warnings


@pytest.mark.parametrize(
    ("directive", "per_decade"),
    [(".noise V(out) V1 dec 20 10 100k", 20), (".NOISE v(OUT) v1 oct 10 1k 100k", 33)],
)
def test_noise_is_imported(directive: str, per_decade: int) -> None:
    result = divider(directive)
    analysis = result.analysis
    assert isinstance(analysis, NoiseAnalysis)
    assert analysis.points_per_decade == per_decade
    assert node_of(result, analysis.output_pin) == "out"


def test_noise_with_a_linear_sweep_and_a_reference() -> None:
    result = divider(".noise V(out,in) V1 lin 100 10 100k")
    analysis = result.analysis
    assert isinstance(analysis, NoiseAnalysis)
    assert (analysis.start_frequency, analysis.stop_frequency) == (10, 100e3)
    assert analysis.points_per_decade == 25  # 100 points on 4 decades
    assert node_of(result, analysis.output_pin) == "out"
    assert node_of(result, analysis.output_ref_pin) == "in"


@pytest.mark.parametrize(
    "directive",
    [
        ".tf V(nowhere) V1",  # no node of that name
        ".tf V(0) V1",  # the ground
        ".tf V(gnd,out) V1",
        ".tf V(out,out) V1",  # the output as its own reference
        ".tf V(out,nowhere) V1",
        ".tf V(out) R1",  # not a source
        ".tf I(R1) V1",  # a current is measured in a voltage source only
        ".noise I(V1) V1 dec 10 1 1k",  # .noise measures a voltage
        ".noise V(out) V1 list 10k",
        ".noise V(out) V1 dec 10 1k 10",  # start after stop
        ".tf V(out) V1 dec 10 1 1k",
        ".tf I(V1) V1 dec 10 1 1k",
        ".tf V(out)",
    ],
)
def test_unreadable_tf_and_noise(directive: str) -> None:
    result = divider(directive)
    assert result.analysis is None
    assert f"La directive « {directive} » n'a pas pu être lue." in result.warnings


def test_tf_with_a_type_missing_from_the_library_is_not_read() -> None:
    # build_nodes reads the pins in the library: a type it lacks stops the directive, not the
    # import with a KeyError.
    result = divider(".op")
    result.schematic.components.append(
        Component(id="c99", type="not_in_library", position=Point(x=0, y=0))
    )
    by_name = {(c.name or "").lower(): c for c in result.schematic.components}
    assert _small_signal(".tf V(out) V1", by_name, result) is None


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_imported_tf_simulates() -> None:
    from fastapi.testclient import TestClient

    from app.main import app

    imported = divider(".tf V(out) V1")
    request = {
        "schematic": imported.schematic.model_dump(mode="json", by_alias=True),
        "analysis": imported.analysis.model_dump(mode="json"),
    }
    result = TestClient(app).post("/api/simulate", json=request).json()
    assert result["errors"] == []
    assert result["transfer"]["gain"] == pytest.approx(0.5)
