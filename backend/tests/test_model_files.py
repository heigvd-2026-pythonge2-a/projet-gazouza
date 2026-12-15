"""Model files (#416): choices added to the 'model' list of an existing component type."""

import importlib.util
import json
import logging
from pathlib import Path

import pytest

from app.models import OpAnalysis, Schematic
from app.netlist import library as library_module
from app.netlist.generate import generate_netlist
from app.netlist.library import (
    ModelFile,
    add_models,
    get_library,
    load_library,
    load_model_files,
    model_shape,
    read_model_file,
    user_models_dir,
)
from tests.test_opamps import has_ngspice, inverting, output

BUNDLED = load_library()
SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "check_models.py"

# A 5-pin op-amp like OA_GENERIC, with a lower gain (10^4): enough to tell them apart.
OPAMP_TEXT = (
    ".subckt OA_TEST inp inn out vp vn\n"
    "* test model, not a real part\n"
    "Rin inp inn 1Meg\n"
    "Gm 0 int inp inn 100u\n"
    "Rint int 0 100Meg\n"
    "Cint int 0 159p\n"
    "Eout out 0 int 0 1\n"
    ".ends OA_TEST"
)
NPN_TEXT = ".model Q_TEST NPN(Is=1.8f Bf=400 Vaf=60)"


def model(value: str, text: str, label: str = "Modèle de test") -> dict:
    return {"value": value, "label": label, "text": text}


def model_file(component_type: str, *models: dict) -> dict:
    return {"type": component_type, "models": list(models)}


def add(data: dict) -> dict:
    return add_models(BUNDLED, ModelFile.model_validate(data), "test.json")


def write(directory: Path, name: str, data: object) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / name
    path.write_text(json.dumps(data) if not isinstance(data, str) else data, encoding="utf-8")
    return path


def options(library: dict, component_type: str) -> list[str]:
    choice = next(p for p in library[component_type].params if p.name == "model")
    return [o.value for o in choice.options]


# --- Adding models --------------------------------------------------------------------------


def test_a_subckt_becomes_a_choice_of_the_real_opamp() -> None:
    library = add(model_file("opamp_real", model("OA_TEST", OPAMP_TEXT, "Test (gain 10⁴)")))
    assert options(library, "opamp_real") == [*options(BUNDLED, "opamp_real"), "OA_TEST"]
    assert library["opamp_real"].models["OA_TEST"] == OPAMP_TEXT
    choice = next(p for p in library["opamp_real"].params if p.name == "model")
    assert choice.options[-1].label == "Test (gain 10⁴)"
    assert choice.default == "OA_GENERIC"  # a new model never changes the default


def test_the_bundled_library_is_not_changed() -> None:
    before = options(BUNDLED, "npn")
    add(model_file("npn", model("Q_TEST", NPN_TEXT)))
    assert options(BUNDLED, "npn") == before
    assert "Q_TEST" not in before


@pytest.mark.parametrize(
    ("component_type", "text"),
    [
        ("diode", ".model D_TEST D(Is=2n Rs=0.5 Bv=40)"),
        ("zener", ".model D_TEST D(Is=1n Bv=6.8 Ibv=5m)"),  # list labelled "Tension Zener"
        ("led", ".model D_TEST D(Is=1e-20 N=1.8 Rs=5)"),  # list labelled "Couleur"
        ("pnp", ".model D_TEST PNP(Bf=250)"),
        ("nmos", ".model D_TEST NMOS(Vto=1.6 Kp=0.1)"),
        ("pmos", ".model D_TEST PMOS(Vto=-1.6 Kp=0.05)"),
        ("opamp", ".subckt D_TEST inp inn out\nE1 out 0 inp inn 1e5\n.ends"),
    ],
)
def test_every_type_with_a_model_list_accepts_models(component_type: str, text: str) -> None:
    assert options(add(model_file(component_type, model("D_TEST", text))), component_type)[-1] == (
        "D_TEST"
    )


def test_one_file_can_add_several_models() -> None:
    second = NPN_TEXT.replace("Q_TEST", "Q_TEST2")
    library = add(model_file("npn", model("Q_TEST", NPN_TEXT), model("Q_TEST2", second)))
    assert options(library, "npn") == [*options(BUNDLED, "npn"), "Q_TEST", "Q_TEST2"]


def test_the_chosen_model_is_written_in_the_netlist() -> None:
    library = add(model_file("opamp_real", model("OA_TEST", OPAMP_TEXT)))
    circuit = inverting("opamp_real", 0.5)
    circuit.components[3].params["model"] = "OA_TEST"
    netlist = generate_netlist(circuit, OpAnalysis(), library).netlist
    assert "X1 0 n2 out n3 n4 OA_TEST\n" in netlist
    assert netlist.count(".subckt OA_TEST") == 1
    assert "OA_GENERIC" not in netlist


def test_an_unknown_model_is_still_refused() -> None:
    # Without its file, a schematic using the model gets the usual error.
    circuit = inverting("opamp_real", 0.5)
    circuit.components[3].params["model"] = "OA_TEST"
    assert generate_netlist(circuit, OpAnalysis(), BUNDLED).errors


@pytest.mark.parametrize(
    ("text", "shape"),
    [
        (".model D1 D(Is=1n)", ("model", "d")),
        (".model Q1 NPN (Bf=100)", ("model", "npn")),
        (".model M1 nmos level=1", ("model", "nmos")),
        (".subckt A 1 2 3\n.ends", ("subckt", 3)),
        (".subckt A 1 2 3 4 5 params: Gain=10\n.ends", ("subckt", 5)),
        (".subckt A 1 2 Gain=10\n.ends", ("subckt", 2)),
        # Pins continued on '+' lines, as some manufacturers write them (review of #429).
        (".subckt A 1 2 3\n+ 4 5\nR1 1 2 1k\n.ends", ("subckt", 5)),
        (".subckt A 1 2\n+ 3 4 5 params: Gain=10\n+ Rout=75\n.ends", ("subckt", 5)),
        (".model Q1\n+ NPN(Bf=100)", ("model", "npn")),
        # A comment or blank line does not end the header (review of #710).
        (".model Q1\n* type below\n+ NPN(Bf=100)", ("model", "npn")),
        (".subckt A 1 2\n\n+ 3 4\n.ends", ("subckt", 4)),
    ],
)
def test_model_shape(text: str, shape: tuple) -> None:
    assert model_shape(text) == shape


# --- Refused models -------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("data", "reason"),
    [
        (model_file("relay", model("Q_TEST", NPN_TEXT)), "unknown component type"),
        (model_file("switch", model("SW_TEST", ".model SW_TEST SW")), "has no 'model' list"),
        (model_file("resistor", model("R_TEST", ".model R_TEST R")), "has no 'model' list"),
        (model_file("npn", model("Q_NPN_GP", NPN_TEXT)), "already used"),
        (model_file("pnp", model("q_npn_gp", NPN_TEXT)), "already used"),  # case ignored
        (model_file("npn", model("D_SIGNAL", NPN_TEXT)), "already used"),  # another type's
        (
            model_file("npn", model("Q_TEST", NPN_TEXT), model("q_test", NPN_TEXT)),
            "already used",
        ),
        (model_file("npn", model("Q_TEST", ".model Q_TEST PNP(Bf=100)")), "type pnp"),
        (model_file("opamp_real", model("Q_TEST", NPN_TEXT)), "cannot replace"),
        (
            model_file("opamp_real", model("OA_TEST", OPAMP_TEXT.replace(" vp vn", ""))),
            "with 3 pins cannot replace a .subckt with 5 pins",
        ),
        (model_file("npn", model("Q_TEST", ".include evil.lib")), "must start with"),
        (
            model_file("opamp_real", model("OA_TEST", OPAMP_TEXT.replace("Rint", ".lib x\nR"))),
            "'.lib' is not allowed",
        ),
        (
            model_file("opamp_real", model("OA_TEST", OPAMP_TEXT.replace("Rint", "Tx"))),
            "element 'Tx",
        ),
        (
            model_file("opamp_real", model("OA_TEST", OPAMP_TEXT.replace("Rint", "A1"))),
            "element 'A1",
        ),
        (
            model_file(
                "opamp_real",
                model("OA_TEST", OPAMP_TEXT.replace("Rint", ".model QX VDMOS\nRint")),
            ),
            "model type 'vdmos'",
        ),
        (model_file("npn", model("Q_TEST", NPN_TEXT.replace("Is", "µs"))), "printable ASCII"),
        (model_file("npn", model("1N4148", ".model 1N4148 NPN")), "invalid name"),
    ],
)
def test_refused_model(data: dict, reason: str) -> None:
    with pytest.raises(ValueError, match=reason) as error:
        add(data)
    assert str(error.value).startswith("test.json: ")  # says which file to fix


@pytest.mark.parametrize(
    "data",
    [
        {"type": "npn", "models": []},
        {"type": "npn", "models": [model("Q_TEST", NPN_TEXT)], "extra": 1},
        {"type": "npn", "models": [{**model("Q_TEST", NPN_TEXT), "default": True}]},
        {"type": "npn", "models": [model("Q_TEST", NPN_TEXT, label="")]},
        {"type": "npn", "models": [model("Q_TEST", NPN_TEXT, label="x" * 81)]},
    ],
)
def test_broken_model_file(tmp_path: Path, data: dict) -> None:
    with pytest.raises(ValueError, match="^bad.json: "):
        read_model_file(write(tmp_path, "bad.json", data))


@pytest.mark.parametrize("content", ["{not json", "\udcff"])
def test_unreadable_model_file(tmp_path: Path, content: str) -> None:
    path = tmp_path / "bad.json"
    path.write_bytes(content.encode("utf-8", "surrogateescape"))
    with pytest.raises(ValueError, match="^bad.json: "):
        read_model_file(path)


def test_too_large_model_file(tmp_path: Path) -> None:
    path = write(tmp_path, "big.json", " " * (300 * 1024))
    with pytest.raises(ValueError, match="larger than 256 kB"):
        read_model_file(path)


def test_a_source_is_kept() -> None:
    entry = {**model("Q_TEST", NPN_TEXT), "source": "https://example.com/bc547.lib"}
    assert ModelFile.model_validate(model_file("npn", entry)).models[0].source


# --- Folders --------------------------------------------------------------------------------


def copy_library(tmp_path: Path) -> Path:
    for path in library_module.LIBRARY_DIR.glob("*.json"):
        (tmp_path / path.name).write_text(path.read_text("utf-8"), encoding="utf-8")
    return tmp_path


def test_bundled_model_files_are_part_of_the_library(tmp_path: Path) -> None:
    directory = copy_library(tmp_path)
    write(directory / "models", "test.json", model_file("npn", model("Q_TEST", NPN_TEXT)))
    assert "Q_TEST" in options(load_library(directory), "npn")


def test_a_broken_bundled_model_file_stops_the_loading(tmp_path: Path) -> None:
    directory = copy_library(tmp_path)
    write(directory / "models", "bad.json", model_file("relay", model("Q_TEST", NPN_TEXT)))
    with pytest.raises(ValueError, match="bad.json: unknown component type"):
        load_library(directory)


def test_a_broken_user_file_is_left_out(tmp_path: Path) -> None:
    library = dict(BUNDLED)
    write(tmp_path, "a_good.json", model_file("npn", model("Q_TEST", NPN_TEXT)))
    # One bad model makes the whole file left out, not half of it.
    write(
        tmp_path,
        "b_half.json",
        model_file("pnp", model("Q_PNP_TEST", ".model Q_PNP_TEST PNP"), model("X", NPN_TEXT)),
    )
    write(tmp_path, "c_broken.json", "{")
    write(tmp_path, "notes.txt", "not a model file")
    problems = load_model_files(library, tmp_path, strict=False)
    assert [p.split(":")[0] for p in problems] == ["b_half.json", "c_broken.json"]
    assert options(library, "npn") == [*options(BUNDLED, "npn"), "Q_TEST"]
    assert options(library, "pnp") == options(BUNDLED, "pnp")


def test_two_user_files_cannot_use_one_name(tmp_path: Path) -> None:
    library = dict(BUNDLED)
    write(tmp_path, "a.json", model_file("npn", model("Q_TEST", NPN_TEXT)))
    write(tmp_path, "b.json", model_file("npn", model("Q_TEST", NPN_TEXT)))
    problems = load_model_files(library, tmp_path, strict=False)
    assert len(problems) == 1 and "b.json" in problems[0]


def test_a_refused_file_keeps_none_of_its_names(tmp_path: Path) -> None:
    """The names are gathered once per folder (#534): a refused file must not reserve them."""
    library = dict(BUNDLED)
    write(
        tmp_path,
        "a_half.json",
        model_file("npn", model("Q_TEST", NPN_TEXT), model("Q_TEST", NPN_TEXT)),  # twice
    )
    write(tmp_path, "b.json", model_file("npn", model("Q_TEST", NPN_TEXT)))
    problems = load_model_files(library, tmp_path, strict=False)
    assert [p.split(":")[0] for p in problems] == ["a_half.json"]
    assert options(library, "npn") == [*options(BUNDLED, "npn"), "Q_TEST"]


def test_no_user_folder_is_fine(tmp_path: Path) -> None:
    assert load_model_files(dict(BUNDLED), tmp_path / "missing", strict=False) == []


@pytest.mark.parametrize(
    ("env", "expected"),
    [
        ({"PSICE_MODELS_DIR": ""}, None),
        ({"PSICE_MODELS_DIR": "  "}, None),
        ({"PSICE_MODELS_DIR": "D:/models"}, Path("D:/models")),
        ({"APPDATA": "C:/Users/x/AppData"}, Path("C:/Users/x/AppData/Psice/models")),
        ({}, None),
    ],
)
def test_user_models_dir(
    monkeypatch: pytest.MonkeyPatch, env: dict[str, str], expected: Path | None
) -> None:
    monkeypatch.delenv("PSICE_MODELS_DIR", raising=False)
    monkeypatch.delenv("APPDATA", raising=False)
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    assert user_models_dir() == expected


@pytest.fixture
def fresh_library():
    get_library.cache_clear()
    yield
    get_library.cache_clear()


def test_get_library_reads_the_user_folder(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
    fresh_library: None,
) -> None:
    write(tmp_path, "mine.json", model_file("npn", model("Q_TEST", NPN_TEXT)))
    write(tmp_path, "broken.json", model_file("relay", model("Q_X", NPN_TEXT)))
    monkeypatch.setenv("PSICE_MODELS_DIR", str(tmp_path))
    with caplog.at_level(logging.WARNING):
        library = get_library()
    assert "Q_TEST" in options(library, "npn")
    assert "broken.json: unknown component type" in caplog.text


def test_get_library_without_user_folder(fresh_library: None) -> None:
    assert options(get_library(), "npn") == options(BUNDLED, "npn")


# --- Checker script -------------------------------------------------------------------------


def load_script():
    spec = importlib.util.spec_from_file_location("check_models", SCRIPT)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_check_script(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    script = load_script()
    good = write(tmp_path, "good.json", model_file("npn", model("Q_TEST", NPN_TEXT)))
    bad = write(tmp_path, "bad.json", model_file("npn", model("Q_NPN_GP", NPN_TEXT)))
    assert script.check([good]) is True
    assert script.check([good, bad]) is False
    out = capsys.readouterr().out
    assert "OK      good.json : Q_TEST -> liste « Modèle » de « Transistor NPN »" in out
    assert "REFUSÉ  bad.json: model 'Q_NPN_GP': this name is already used" in out


def test_check_script_main(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    script = load_script()
    good = write(tmp_path, "good.json", model_file("npn", model("Q_TEST", NPN_TEXT)))
    monkeypatch.setenv("PSICE_MODELS_DIR", str(tmp_path / "models"))
    for argv, code in [([], 2), ([str(good)], 0), ([str(tmp_path / "missing.json")], 1)]:
        monkeypatch.setattr("sys.argv", ["check_models.py", *argv])
        with pytest.raises(SystemExit) as exit_info:
            script.main()
        assert exit_info.value.code == code
    assert "À copier dans" in capsys.readouterr().out


# --- With the real ngspice ------------------------------------------------------------------


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_an_added_opamp_model_simulates(monkeypatch: pytest.MonkeyPatch) -> None:
    library = add(model_file("opamp_real", model("OA_TEST", OPAMP_TEXT)))
    monkeypatch.setattr("app.netlist.generate.get_library", lambda: library)
    circuit = inverting("opamp_real", 0.1)
    circuit.components[3].params["model"] = "OA_TEST"
    # Gain -10 with an open-loop gain of 10^4: about 0.1 % lower than the ideal -1 V.
    assert output(circuit) == pytest.approx(-1.0, rel=3e-3)


@pytest.mark.ngspice
@pytest.mark.skipif(not has_ngspice(), reason="ngspice is not available")
def test_an_added_transistor_model_simulates(monkeypatch: pytest.MonkeyPatch) -> None:
    library = add(model_file("npn", model("Q_TEST", NPN_TEXT)))
    monkeypatch.setattr("app.netlist.generate.get_library", lambda: library)
    circuit = Schematic.model_validate(
        {
            "components": [
                {"id": "v", "type": "voltage_source", "name": "V1", "position": {"x": 0, "y": 0},
                 "params": {"waveform": "dc", "dc": "5"}},
                {"id": "rb", "type": "resistor", "name": "RB", "position": {"x": 0, "y": 0},
                 "params": {"resistance": "430k"}},
                {"id": "rc", "type": "resistor", "name": "RC", "position": {"x": 0, "y": 0},
                 "params": {"resistance": "1k"}},
                {"id": "q", "type": "npn", "name": "Q1", "position": {"x": 0, "y": 0},
                 "params": {"model": "Q_TEST"}},
                {"id": "g", "type": "ground", "position": {"x": 0, "y": 0}, "params": {}},
                {"id": "lo", "type": "label", "position": {"x": 0, "y": 0},
                 "params": {"net": "out"}},
            ],
            "wires": [
                {"id": "w1", "from": {"comp": "v", "pin": "+"}, "to": {"comp": "rb", "pin": "1"}},
                {"id": "w2", "from": {"comp": "v", "pin": "+"}, "to": {"comp": "rc", "pin": "1"}},
                {"id": "w3", "from": {"comp": "rb", "pin": "2"}, "to": {"comp": "q", "pin": "B"}},
                {"id": "w4", "from": {"comp": "rc", "pin": "2"}, "to": {"comp": "q", "pin": "C"}},
                {"id": "w5", "from": {"comp": "q", "pin": "E"}, "to": {"comp": "g", "pin": "1"}},
                {"id": "w6", "from": {"comp": "v", "pin": "-"}, "to": {"comp": "g", "pin": "1"}},
                {"id": "w7", "from": {"comp": "q", "pin": "C"}, "to": {"comp": "lo", "pin": "1"}},
            ],
        }
    )  # fmt: skip
    # Ib = (5 - 0.65) / 430k ≈ 10 µA, Ic = Bf * Ib ≈ 4 mA: Vc ≈ 5 - 4 = 1 V, well below 5 V.
    assert 0.3 < output(circuit) < 2.0


def test_an_opamp_with_its_pins_on_two_lines_is_accepted() -> None:
    text = OPAMP_TEXT.replace(" inp inn out vp vn\n", " inp inn out\n+ vp vn\n")
    assert text != OPAMP_TEXT
    library = add(model_file("opamp_real", model("OA_TEST", text)))
    assert "OA_TEST" in options(library, "opamp_real")


def test_the_engine_rules_are_those_of_the_runner() -> None:
    # library.py repeats the allow-lists of app/engines/runner.py (Antoine) to refuse a model
    # file when it is loaded: both must stay the same (review of #429).
    from app.engines import runner

    assert set(library_module.ENGINE_ELEMENTS) == set(runner._ALLOWED_ELEMENT_PREFIXES)
    assert library_module.ENGINE_MODEL_TYPES == runner._ALLOWED_MODEL_TYPES
