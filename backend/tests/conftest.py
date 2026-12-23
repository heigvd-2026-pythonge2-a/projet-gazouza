"""Shared test set-up."""

import logging
import os
import sys
import threading
from collections.abc import Iterator

import pytest

# The tests use the bundled library only, never the model files of the developer's
# %APPDATA%\Psice\models folder (#416).
os.environ["PSICE_MODELS_DIR"] = ""


@pytest.fixture
def restore_process_hooks() -> Iterator[None]:
    """Undo the process-wide logging set-up of the launcher's `main()`.

    Without it, the log file handlers pile up on the root logger, and pytest no longer reports
    the exceptions raised in threads by the following tests.
    """
    root_logger = logging.getLogger()
    handlers = list(root_logger.handlers)
    level = root_logger.level
    sys_hook = sys.excepthook
    threading_hook = threading.excepthook
    yield
    sys.excepthook = sys_hook
    threading.excepthook = threading_hook
    root_logger.setLevel(level)
    for handler in list(root_logger.handlers):
        if handler not in handlers:
            root_logger.removeHandler(handler)
            handler.close()
