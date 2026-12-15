"""LTspice import correctness found by the S11-12 backend audit (#697)."""

import pytest

from app.importers.asc import import_asc
from app.importers.asc_params import evaluate
from app.models import DcAnalysis
from tests.test_import_asc import asc
from tests.test_import_coupled import mains


@pytest.mark.parametrize(
    "value", ["EXP(0 5 1m 1m 2m 1m)", "PWL REPEAT FOREVER (0 0 1m 5) ENDREPEAT"]
)
def test_a_skipped_waveform_is_set_to_zero_not_to_5_volts(value: str) -> None:
    result = import_asc(asc("SYMBOL voltage 0 0 R0", "SYMATTR InstName V1",
                            f"SYMATTR Value {value}"))  # fmt: skip
    assert result.error_params[0]["variant"] == "unsupported_waveform"
    params = result.schematic.components[0].params
    assert (params["waveform"], params["dc"]) == ("dc", "0")


@pytest.mark.parametrize("micro", ["µ", "μ"])  # micro sign and Greek mu
def test_both_micro_signs_are_read_in_a_param(micro: str) -> None:
    assert evaluate(f"2{micro} * 3", {}) == pytest.approx(6e-6)


def test_the_same_inst_name_twice_is_renamed() -> None:
    result = import_asc(
        asc(
            "SYMBOL res 0 0 R0",
            "SYMATTR InstName R1",
            "SYMATTR Value 1k",
            "SYMBOL res 200 0 R0",
            "SYMATTR InstName R1",
            "SYMATTR Value 2k",
        )  # fmt: skip
    )
    names = [c.name for c in result.schematic.components]
    assert names == ["R1", "R1_2"]
    assert {"variant": "renamed_taken", "name": "R1", "new_name": "R1_2"} in (result.warning_params)


def test_a_transformer_does_not_take_the_name_of_an_op_amp() -> None:
    text = mains(extra="SYMBOL opamp 600 0 R0\nSYMATTR InstName K1\n")
    names = [c.name for c in import_asc(text).schematic.components]
    assert "K1" in names and "K1_2" in names


def test_dc_on_a_resistor_is_not_a_sweep() -> None:
    result = import_asc(
        asc(
            "SYMBOL res 0 0 R0",
            "SYMATTR InstName R1",
            "SYMATTR Value 1k",
            "TEXT 0 200 Left 2 !.dc R1 0 1k 10",
        )  # fmt: skip
    )
    assert not isinstance(result.analysis, DcAnalysis)
    assert any("pas une source" in w for w in result.warnings)


def test_a_wide_lin_sweep_gives_a_finite_number_of_points_per_decade() -> None:
    result = import_asc(
        asc(
            "SYMBOL voltage 0 0 R0",
            "SYMATTR InstName V1",
            "SYMATTR Value AC 1",
            "TEXT 0 200 Left 2 !.ac lin 1000 1e-200 1e200",
        )
    )
    assert result.analysis is not None
    assert result.analysis.points_per_decade == 3  # ceil(999 / 400 decades), not 1 from inf
