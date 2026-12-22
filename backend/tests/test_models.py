"""The contract accepts the shapes described in docs/format-schema.md and rejects the others."""

import pytest
from pydantic import TypeAdapter, ValidationError

from app.models import (
    Analysis,
    Component,
    ComponentTarget,
    Diagnostic,
    FreeEnd,
    JunctionEnd,
    JunctionTarget,
    NetTarget,
    NoiseAnalysis,
    ParameterStep,
    PinEnd,
    PinTarget,
    Point,
    Schematic,
    SimulationProgress,
    SimulationRequest,
    SimulationResult,
    Text,
    TextOffset,
    TfAnalysis,
    Trace,
    TranAnalysis,
    Wire,
    WireEnd,
    WireTarget,
)

# --- Wire ends ----------------------------------------------------------------------------

wire_end = TypeAdapter(WireEnd)


@pytest.mark.parametrize(
    ("data", "expected_type"),
    [
        ({"comp": "c1", "pin": "+"}, PinEnd),
        ({"junction": "j1"}, JunctionEnd),
        ({"x": 6, "y": 2}, FreeEnd),
    ],
)
def test_wire_end_shapes(data: dict, expected_type: type) -> None:
    assert isinstance(wire_end.validate_python(data), expected_type)


@pytest.mark.parametrize(
    "data",
    [
        {"comp": "c1", "pin": "+", "junction": "j1"},  # two shapes at once
        {"comp": "c1"},  # pin missing
        {"pin": "+"},  # component missing
        {"x": 6},  # y missing
        {},  # nothing
        None,  # `null` is not accepted: a free end needs a position
    ],
)
def test_wire_end_rejects_invalid_shapes(data: object) -> None:
    with pytest.raises(ValidationError):
        wire_end.validate_python(data)


# --- Wires --------------------------------------------------------------------------------


def test_wire_uses_from_in_json() -> None:
    wire = Wire.model_validate_json(
        '{"id": "w1", "from": {"comp": "c1", "pin": "+"}, "to": {"junction": "j1"}}'
    )
    assert wire.from_ == PinEnd(comp="c1", pin="+")
    assert wire.points == []


def test_wire_is_written_back_with_from() -> None:
    # Even without `by_alias=True`: the backend may save a `.psice.json` itself (LTspice import).
    wire = Wire(id="w1", from_=PinEnd(comp="c1", pin="+"), to=JunctionEnd(junction="j1"))
    assert "from" in wire.model_dump()
    assert '"from"' in wire.model_dump_json()
    assert "from_" not in wire.model_dump_json()


def test_wire_without_from_is_rejected() -> None:
    with pytest.raises(ValidationError):
        Wire.model_validate({"id": "w1", "to": {"junction": "j1"}})


# --- Schematic ----------------------------------------------------------------------------


def test_minimal_schematic() -> None:
    schematic = Schematic.model_validate({})
    assert schematic.version == 2
    assert schematic.title is None
    assert schematic.components == schematic.junctions == schematic.wires == []
    assert schematic.texts == []


def test_old_version_is_rejected() -> None:
    with pytest.raises(ValidationError):
        Schematic.model_validate({"version": 1})


def test_ground_and_label_have_no_name() -> None:
    schematic = Schematic.model_validate(
        {
            "components": [
                {"id": "c1", "type": "ground", "position": {"x": 0, "y": 4}},
                {
                    "id": "c2",
                    "type": "label",
                    "position": {"x": 0, "y": -3},
                    "params": {"net": "out"},
                },
            ]
        }
    )
    assert [c.name for c in schematic.components] == [None, None]


@pytest.mark.parametrize("rotation", [0, 45, 90, 135, 180, 225, 270, 315])
def test_rotation_by_eighths_of_a_turn(rotation: int) -> None:
    # Diagonals (#163): a Graetz bridge with its diodes as a diamond.
    component = {"id": "c1", "type": "resistor", "position": {"x": 0, "y": 0},
                 "rotation": rotation}  # fmt: skip
    assert Schematic.model_validate({"components": [component]}).components[0].rotation == rotation


@pytest.mark.parametrize("rotation", [30, 360, -90])
def test_other_rotations_are_rejected(rotation: int) -> None:
    component = {"id": "c1", "type": "resistor", "position": {"x": 0, "y": 0},
                 "rotation": rotation}  # fmt: skip
    with pytest.raises(ValidationError):
        Schematic.model_validate({"components": [component]})


def test_unknown_keys_are_ignored() -> None:
    # Deliberate: a file saved by a newer editor (extra display metadata) still opens.
    schematic = Schematic.model_validate(
        {
            "zoom": 2,
            "components": [
                {"id": "c1", "type": "ground", "position": {"x": 0, "y": 0}, "color": "red"}
            ],
        }
    )
    assert "zoom" not in schematic.model_dump()
    assert "color" not in schematic.components[0].model_dump()


def test_component_texts_are_placed_automatically_by_default() -> None:
    component = Component.model_validate(
        {"id": "c1", "type": "resistor", "position": {"x": 0, "y": 0}}
    )
    assert component.name_offset is None
    assert component.value_offset is None


def test_component_text_offsets_take_half_grid_steps() -> None:
    component = Component.model_validate(
        {
            "id": "c1",
            "type": "resistor",
            "position": {"x": 0, "y": 0},
            "name_offset": {"x": 1.5, "y": -0.5},
            "value_offset": {"x": 1.5, "y": 0.5},
        }
    )
    assert component.name_offset == TextOffset(x=1.5, y=-0.5)
    assert component.model_dump()["value_offset"] == {"x": 1.5, "y": 0.5}


def test_free_text_keeps_its_line_breaks() -> None:
    schematic = Schematic.model_validate(
        {"texts": [{"id": "t1", "position": {"x": 2, "y": -4}, "content": "Entrée\n10 V"}]}
    )
    assert schematic.texts == [Text(id="t1", position=Point(x=2, y=-4), content="Entrée\n10 V")]


def test_free_text_without_style_is_plain() -> None:
    """A text saved before #376 opens with the default style."""
    text = Text.model_validate({"id": "t1", "position": {"x": 0, "y": 0}, "content": "Note"})
    assert text.model_dump(exclude={"id", "position", "content"}) == {
        "size": "normal",
        "bold": False,
        "italic": False,
        "align": "left",
        "color": "default",
        "frame": False,
        "rotation": 0,
        "vertical": "up",
        "mirror": False,
    }


def test_free_text_keeps_its_style() -> None:
    style = {
        "size": "title",
        "bold": True,
        "italic": True,
        "align": "center",
        "color": "blue",
        "frame": True,
        "rotation": 270,
        "vertical": "down",
        "mirror": True,
    }
    data = {"id": "t1", "position": {"x": 0, "y": 0}, "content": "Filtre RC", **style}
    assert Text.model_validate(data).model_dump() == data


@pytest.mark.parametrize(
    "style",
    [
        {"size": "huge"},
        {"align": "justify"},
        {"color": "#ff0000"},  # palette names only: the editor picks the shade for the theme
        {"rotation": 45},  # a text turns by quarter turns only
        {"rotation": -90},
        {"mirror": "maybe"},
        {"vertical": "left"},
        {"size": 0.29},  # from 0.3 to 5 grid units
        {"size": 5.1},
        {"size": 0},
        {"size": float("nan")},
        {"size": float("inf")},
        {"size": "1.1"},
        {"size": True},
    ],
)
def test_free_text_rejects_an_unknown_style(style: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        Text.model_validate({"id": "t1", "position": {"x": 0, "y": 0}, "content": "x", **style})


@pytest.mark.parametrize("size", ["small", "large", 0.3, 1.1, 2, 5])
def test_free_text_size_is_a_name_or_a_height(size: str | float) -> None:
    data = {"id": "t1", "position": {"x": 0, "y": 0}, "content": "x", "size": size}
    text = Text.model_validate(data)
    assert text.size == size
    assert Text.model_validate_json(text.model_dump_json()) == text


@pytest.mark.parametrize(
    "text",
    [
        {"id": "t1", "content": "sans position"},
        {"id": "t1", "position": {"x": 0.5, "y": 0}, "content": "hors grille"},
        {"id": "t1", "position": {"x": 0, "y": 0}, "content": "x" * 2001},
    ],
)
def test_invalid_free_text_is_rejected(text: dict) -> None:
    with pytest.raises(ValidationError):
        Schematic.model_validate({"texts": [text]})


def test_limits_of_the_parameters() -> None:
    """The same as the editor's, so that a file it opens is never refused here (#765)."""
    parameter = {"name": "P", "value": "1"}
    assert len(Schematic.model_validate({"parameters": [parameter] * 200}).parameters) == 200
    long = {"name": "P", "value": "1" * 100_000}
    assert Schematic.model_validate({"parameters": [long]}).parameters
    for refused in ([parameter] * 201, [{**long, "value": "1" * 100_001}],
                    [{"name": "P" * 100_001, "value": "1"}]):  # fmt: skip
        with pytest.raises(ValidationError):
            Schematic.model_validate({"parameters": refused})


@pytest.mark.parametrize("x", [float("nan"), float("inf"), float("-inf")])
def test_an_offset_is_a_finite_number(x: float) -> None:
    with pytest.raises(ValidationError):
        TextOffset.model_validate({"x": x, "y": 0})


# --- Diagnostics --------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("data", "expected_type"),
    [
        ({"comp": "c2"}, ComponentTarget),
        ({"comp": "c2", "pin": "2"}, PinTarget),
        ({"wire": "w3"}, WireTarget),
        ({"junction": "j1"}, JunctionTarget),
        ({"net": "n3"}, NetTarget),
    ],
)
def test_target_shapes(data: dict, expected_type: type) -> None:
    diagnostic = Diagnostic.model_validate(
        {"code": "PIN_NOT_CONNECTED", "message": "...", "targets": [data]}
    )
    assert isinstance(diagnostic.targets[0], expected_type)


def test_diagnostic_without_targets() -> None:
    diagnostic = Diagnostic.model_validate({"code": "NO_GROUND", "message": "Pas de masse."})
    assert diagnostic.targets == []


def test_unknown_code_is_rejected() -> None:
    with pytest.raises(ValidationError):
        Diagnostic.model_validate({"code": "SOMETHING_ELSE", "message": "..."})


@pytest.mark.parametrize("points", [0, -5, 1.5])
def test_tran_points_must_be_a_positive_integer(points: float) -> None:
    with pytest.raises(ValidationError):
        TranAnalysis.model_validate({"stop_time": 1e-3, "points": points})


def test_tran_points_is_optional() -> None:
    assert TranAnalysis(stop_time=1e-3).points is None


def test_trace_pin_current() -> None:
    """A current of one pin of a transistor (#289); absent for two-pin components."""
    trace = Trace.model_validate(
        {
            "name": "i(Q1:C)",
            "kind": "current",
            "unit": "A",
            "component_id": "q1",
            "pin": "C",
            "values": [0.01],
        }
    )
    assert (trace.component_id, trace.pin) == ("q1", "C")
    two_pins = Trace(name="i(R1)", kind="current", unit="A", component_id="r1", values=[0.005])
    assert two_pins.pin is None


# --- Parameter step (.step, #608) -----------------------------------------------------------

STEP_REQUEST = {
    "schematic": {"version": 2},
    "analysis": {"kind": "op"},
}


@pytest.mark.parametrize(
    "values",
    [
        {"kind": "list", "values": [1000, 2200, 4700]},
        {"kind": "linear", "start": 1000, "stop": 5000, "step": 1000},
        {"kind": "decade", "start": 10, "stop": 1e4, "points": 3},
        {"kind": "octave", "start": 100, "stop": 800, "points": 1},
    ],
)
def test_step_values_kinds(values: dict) -> None:
    request = SimulationRequest.model_validate(
        {**STEP_REQUEST, "step": {"target": "component", "component_id": "c2", "values": values}}
    )
    assert request.step is not None
    assert request.step.values.kind == values["kind"]


@pytest.mark.parametrize(
    "values",
    [
        {"kind": "list", "values": []},
        {"kind": "linear", "start": 0, "stop": 1, "step": 0},
        {"kind": "decade", "start": 0, "stop": 10, "points": 3},
        {"kind": "octave", "start": 1, "stop": 10, "points": 0},
        {"kind": "random", "values": [1]},
    ],
)
def test_bad_step_values_are_rejected(values: dict) -> None:
    with pytest.raises(ValidationError):
        step = {"target": "component", "component_id": "c2", "values": values}
        SimulationRequest.model_validate({**STEP_REQUEST, "step": step})


def test_temperature_step_needs_no_component() -> None:
    step = ParameterStep.model_validate(
        {"target": "temperature", "values": {"kind": "list", "values": [-20, 27, 85]}}
    )
    assert step.component_id is None


@pytest.mark.parametrize(
    "step",
    [
        {"target": "component"},  # which component?
        {"target": "component", "component_id": ""},
        {"target": "temperature", "component_id": "r1"},  # nothing to choose
    ],
)
def test_step_target_and_component_id_must_agree(step: dict) -> None:
    values = {"kind": "list", "values": [1, 2]}
    with pytest.raises(ValidationError):
        ParameterStep.model_validate({**step, "values": values})


def test_request_without_step_is_unchanged() -> None:
    request = SimulationRequest.model_validate(STEP_REQUEST)
    assert request.step is None


def test_result_without_step_has_no_steps() -> None:
    result = SimulationResult(analysis="op")
    assert result.sweep is None
    assert result.steps == []


def test_result_with_steps() -> None:
    result = SimulationResult.model_validate(
        {
            "analysis": "op",
            "traces": [{"name": "v(out)", "kind": "voltage", "unit": "V", "values": [5.0]}],
            "sweep": {"target": "component", "component_id": "c2", "name": "R2", "unit": "Ω"},
            "steps": [
                {"value": 1000, "traces": [
                    {"name": "v(out)", "kind": "voltage", "unit": "V", "values": [5.0]}]},
                {"value": 2200, "traces": [
                    {"name": "v(out)", "kind": "voltage", "unit": "V", "values": [6.875]}]},
            ],
        }
    )  # fmt: skip
    assert [s.value for s in result.steps] == [1000, 2200]
    assert result.steps[0].traces == result.traces


def test_progress_step_counts_from_one() -> None:
    assert SimulationProgress(step=1, step_count=3).step == 1
    with pytest.raises(ValidationError):
        SimulationProgress(step=0, step_count=3)


# --- .tf (#609) -----------------------------------------------------------------------------

OUT = {"comp": "c3", "pin": "1"}  # the output is given by a pin (review of #729)


@pytest.mark.parametrize(
    "output",
    [{"output_pin": OUT}, {"output_pin": OUT, "output_ref_pin": {"comp": "c2", "pin": "1"}},
     {"output_source_id": "c3"}],
)  # fmt: skip
def test_a_tf_has_one_output(output: dict) -> None:
    tf = {"kind": "tf", "input_source_id": "c1", **output}
    analysis = TypeAdapter(Analysis).validate_python(tf)
    assert isinstance(analysis, TfAnalysis)


@pytest.mark.parametrize(
    "output",
    [{}, {"output_pin": OUT, "output_source_id": "c3"},
     {"output_source_id": "c3", "output_ref_pin": OUT}, {"output_pin": {"comp": "c3"}},
     {"output_pin": "out"}],
)  # fmt: skip
def test_a_tf_without_exactly_one_output_is_refused(output: dict) -> None:
    with pytest.raises(ValidationError):
        TypeAdapter(Analysis).validate_python({"kind": "tf", "input_source_id": "c1", **output})


def test_a_tf_result_carries_the_transfer_function() -> None:
    result = SimulationResult.model_validate(
        {"analysis": "tf", "transfer": {
            "gain": 0.5, "gain_unit": "V/V", "input_resistance": 2000.0,
            "output_resistance": 500.0, "output": "v(out)", "input_source": "V1",
        }}
    )  # fmt: skip
    assert result.transfer is not None and result.transfer.gain_unit == "V/V"
    assert result.axis is None and result.traces == []


# --- .noise (#610) --------------------------------------------------------------------------

NOISE = {"kind": "noise", "input_source_id": "c1", "output_pin": {"comp": "c3", "pin": "1"},
         "start_frequency": 10, "stop_frequency": 1e5}  # fmt: skip


def test_a_noise_analysis_sweeps_per_decade_by_default() -> None:
    analysis = TypeAdapter(Analysis).validate_python(NOISE)
    assert isinstance(analysis, NoiseAnalysis) and analysis.points_per_decade == 20
    assert analysis.output_ref_pin is None


@pytest.mark.parametrize(
    "change",
    [{"output_pin": None}, {"output_pin": "out"}, {"start_frequency": 0}, {"stop_frequency": -1},
     {"points_per_decade": 0}, {"stop_frequency": float("inf")}],
)  # fmt: skip
def test_a_bad_noise_analysis_is_refused(change: dict) -> None:
    with pytest.raises(ValidationError):
        TypeAdapter(Analysis).validate_python({**NOISE, **change})


def test_a_noise_result_carries_the_spectra() -> None:
    result = SimulationResult.model_validate(
        {"analysis": "noise", "axis": {"name": "frequency", "unit": "Hz", "values": [10, 100]},
         "noise": {
            "output_spectrum": [1e-9, 1e-9], "input_spectrum": [2e-9, 2e-9],
            "input_unit": "V/√Hz", "output_total": 1e-8, "input_total": 2e-8,
            "input_total_unit": "V", "output": "v(out)", "input_source": "V1",
        }}
    )  # fmt: skip
    assert result.noise is not None and result.noise.input_unit == "V/√Hz"
    assert result.traces == []
