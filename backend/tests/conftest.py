"""Shared test set-up."""

import os

# The tests use the bundled library only, never the model files of the developer's
# %APPDATA%\Psice\models folder (#416).
os.environ["PSICE_MODELS_DIR"] = ""
