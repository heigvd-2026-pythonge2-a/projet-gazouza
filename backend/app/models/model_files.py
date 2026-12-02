"""Installation of a model file from the editor: `POST /api/models` (#472, for #416).

A model file adds real models (NJM4565, BC547...) to the "Modèle" list of a component type.
Its format is checked by the backend (`app/netlist/library.py`, `scripts/check_models.py`).
"""

from pydantic import BaseModel, Field

from app.models.netlist import Diagnostic


class ModelFileRequest(BaseModel):
    text: str = Field(description="Content of the model file (`*.json`), decoded by the client.")
    file_name: str = Field(
        description="Name of the file the user picked, e.g. `njm4565.json`. The file is saved "
        "under this name (cleaned): a user file with the same name is replaced."
    )


class ModelFileResult(BaseModel):
    """Installed: `errors` is empty. Refused: nothing is written and `errors` says why."""

    type: str | None = Field(
        default=None, description="Component type the models were added to. None if refused."
    )
    models: list[str] = Field(
        default_factory=list,
        description="`value` of each model added to the type's « Modèle » list.",
    )
    errors: list[Diagnostic] = Field(
        default_factory=list,
        description="MODEL_FILE_INVALID: the file is refused, the message says why (in French).",
    )
