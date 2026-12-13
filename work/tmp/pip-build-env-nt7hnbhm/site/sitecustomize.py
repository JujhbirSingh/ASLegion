
import os, site, sys

# First, drop system-sites related paths.
original_sys_path = sys.path[:]
known_paths = set()
for path in {'w:\\project1\\backend\\.venv\\lib\\site-packages', 'w:\\project1\\backend\\.venv'}:
    site.addsitedir(path, known_paths=known_paths)
system_paths = set(
    os.path.normcase(path)
    for path in sys.path[len(original_sys_path):]
)
original_sys_path = [
    path for path in original_sys_path
    if os.path.normcase(path) not in system_paths
]
sys.path = original_sys_path

# Second, add lib directories.
# ensuring .pth file are processed.
for path in ['W:\\Project1\\work\\tmp\\pip-build-env-nt7hnbhm\\overlay\\Lib\\site-packages', 'W:\\Project1\\work\\tmp\\pip-build-env-nt7hnbhm\\normal\\Lib\\site-packages']:
    assert not path in sys.path
    site.addsitedir(path)
