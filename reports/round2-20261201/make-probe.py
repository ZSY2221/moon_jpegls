import runpy
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import numpy
# Reuse the frozen fixture generator and keep fixture I/O out of the timing.
folder = Path(sys.argv[2])
driver = runpy.run_path(str(Path(__file__).with_name('round2-native-planar.py')))
for case, planes in driver['fixtures'](['lily', 'tall'], Path.cwd(), numpy):
    if case['ilv'] != 1:
        continue
    raw = planes.astype('<u2').tobytes()
    (folder / f"{case['name']}.raw").write_bytes(raw)
    print(case['name'], driver['digest'](raw))
