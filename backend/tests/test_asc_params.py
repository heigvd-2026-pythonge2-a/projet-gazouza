"""`.param` of an LTspice file, written as numbers in the imported values."""

import pytest

from app.importers.asc import import_asc
from app.importers.asc_params import UnresolvedError, evaluate, read_params, substitute
from app.models import TranAnalysis
from tests.test_import_asc import asc

PARAMS = {"R": 10e3, "C": 1e-9}


@pytest.mark.parametrize(
    ("text", "value"),
    [
        ("R", 10e3),
        ("r", 10e3),  # LTspice names ignore the case
        ("4.7k", 4700),
        ("2*R + 1k", 21e3),
        ("-(R - 1k) / 3", -3000),
        ("1/(2*3.14159*R*C)", pytest.approx(15915.5, rel=1e-5)),
        ("+R", 10e3),
        (".5", 0.5),
    ],
)
def test_evaluate(text: str, value: float) -> None:
    assert evaluate(text, PARAMS) == value


@pytest.mark.parametrize(
    "text",
    [
        "X",  # unknown parameter (set by .step, for example)
        "sin(1)",  # functions are not understood
        "time*2",
        "R/0",
        "(R",
        "(R(2)",
        "R)",
        "R R",
        "2*",
        "",
        "R**2",
        "1kk",
        "__import__('os')",
        "1" + "+1" * 200,  # too long
        "1e300*1e300",  # infinite
    ],
)
def test_evaluate_refuses(text: str) -> None:
    with pytest.raises(UnresolvedError):
        evaluate(text, PARAMS)


def test_read_params() -> None:
    params, unresolved = read_params(
        [".tran 1m", ".param R=10k C = 1n", ".PARAM G={2 * R} K={X}", ".params Q=1 oops"]
    )
    assert params == {"R": 10e3, "C": 1e-9, "G": 20e3, "Q": 1}
    assert unresolved == ["K={X}", "oops"]


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("{R}", "10000"),
        ("{C}", "1e-09"),
        ("SINE(0 {R/1k} 1k)", "SINE(0 10 1k)"),
        ("{X}", "{X}"),  # unknown: left for the netlist to report
        ("1k", "1k"),
    ],
)
def test_substitute(text: str, expected: str) -> None:
    assert substitute(text, PARAMS) == expected


def test_param_values_are_written_in_the_components() -> None:
    lines = ["SYMBOL res 0 0 R0", "SYMATTR InstName R1", "SYMATTR Value {R}",
             "SYMBOL voltage 200 0 R0", "SYMATTR InstName V1", "SYMATTR Value SINE(0 {A} 1k)",
             "TEXT 0 0 Left 2 !.param R=4.7k A=2", "TEXT 0 0 Left 2 !.tran 5m"]  # fmt: skip
    result = import_asc(asc(*lines))
    resistor, source = result.schematic.components
    assert resistor.params["resistance"] == "4700"
    assert source.params["amplitude"] == "2"
    assert result.analysis is not None  # the .param did not hide the .tran
    assert (
        "Les paramètres du fichier (R = 4700, A = 2) sont remplacés par leur valeur"
        in (result.warnings[-1])
    )
    assert not any("ignorée" in w for w in result.warnings)


def test_param_values_are_written_in_the_analysis() -> None:
    lines = ["SYMBOL res 0 0 R0", "SYMATTR InstName R1", "SYMATTR Value 1k",
             "TEXT 0 0 Left 2 !.param tau=1m",
             "TEXT 0 0 Left 2 !.tran 0 {5*tau} 0 {tau/100}"]  # fmt: skip
    result = import_asc(asc(*lines))
    assert result.analysis == TranAnalysis(stop_time=5e-3, max_step=1e-5)


def test_param_that_cannot_be_computed_is_reported() -> None:
    lines = ["SYMBOL res 0 0 R0", "SYMATTR InstName R1", "SYMATTR Value {Rx}",
             "TEXT 0 0 Left 2 !.param Rx={table(1,2)}"]  # fmt: skip
    result = import_asc(asc(*lines))
    assert result.schematic.components[0].params["resistance"] == "{Rx}"
    assert any("« Rx={table(1,2)} » n'a pas pu être calculé" in w for w in result.warnings)


def test_file_without_param_is_unchanged() -> None:
    lines = ["SYMBOL res 0 0 R0", "SYMATTR InstName R1", "SYMATTR Value {R}"]
    result = import_asc(asc(*lines))
    assert result.schematic.components[0].params["resistance"] == "{R}"
    assert not any(".param" in w for w in result.warnings)


def test_constant_expression_needs_no_param() -> None:
    # "{5.1Meg+120K}" (seen in the LTspice examples) is a number written as a sum.
    lines = ["SYMBOL res 0 0 R0", "SYMATTR InstName R1", "SYMATTR Value {5.1Meg+120K}",
             "SYMBOL voltage 200 0 R0", "SYMATTR InstName V1", "SYMATTR Value {3.3/2}"]  # fmt: skip
    resistor, source = import_asc(asc(*lines)).schematic.components
    assert resistor.params["resistance"] == "5220000"
    assert source.params["dc"] == "1.65"


def test_deep_nesting_stays_within_the_recursion_limit() -> None:
    # The 200-character limit bounds the depth: no RecursionError, whatever the file says.
    assert evaluate("(" * 99 + "1" + ")" * 99, PARAMS) == 1
    assert evaluate("-" * 198 + "1", PARAMS) == 1
    with pytest.raises(UnresolvedError):
        evaluate("(" * 1000 + "1" + ")" * 1000, PARAMS)
