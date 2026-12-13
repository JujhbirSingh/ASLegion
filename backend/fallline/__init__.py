import os
from pathlib import Path

# Compiled solver code is kept outside the project, where paths are short and local.
os.environ.setdefault("NUMBA_CACHE_DIR", str(Path.home() / ".fallline" / "numba"))
