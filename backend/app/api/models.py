"""POST /api/models: install a model file chosen in the editor (#472, for #416)."""

from fastapi import APIRouter

from app.models import Diagnostic, ModelFileRequest, ModelFileResult
from app.netlist.library import install_model_file

router = APIRouter()


@router.post("/api/models")
def install_models(request: ModelFileRequest) -> ModelFileResult:
    """A refused file is never written and is not an HTTP error: `errors` says why."""
    try:
        model_file, _ = install_model_file(request.text, request.file_name)
    except ValueError as error:
        message = (
            "Ce fichier de modèles est refusé, rien n'a été ajouté. Raison (pour la personne "
            f"qui a écrit le fichier) : {error}"
        )
        return ModelFileResult(
            errors=[
                Diagnostic(
                    code="MODEL_FILE_INVALID",
                    message=message,
                    params={"reason": str(error)},
                )
            ]
        )
    return ModelFileResult(type=model_file.type, models=[m.value for m in model_file.models])
