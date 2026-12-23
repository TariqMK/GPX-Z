"""End-to-end check of a running GPX-Z: opening a GPX file, showing it on the map, and leaving the file unchanged.

It drives the real app the way a user does: GPX-Z opens a copy of a made-up GPX file handed over on the
command line, fits the map to the route, and the map downloads OpenStreetMap tiles for that area into
GPX-Z-data/tiles. Finding those tiles on disk proves the file was read, parsed, shown on the map, and that
the tile protocol and its cache work. It then checks the GPX file still has its original bytes.
It only touches the copy it makes in the work folder. Standard library only, so it runs on any test machine.
Needs an internet connection, because the tiles come from tile.openstreetmap.org.

Usage:
  python scripts/check_e2e.py --app <GPX-Z executable> --data <its GPX-Z-data folder> [--work <new empty folder>]
      Starts the app itself with the sample, waits, then stops it.
  python scripts/check_e2e.py --prepare --work <new empty folder>
      Writes the sample and prints its path, for when the app must be started another way (for example a
      Windows scheduled task, so the window shows on the desktop). Start GPX-Z with that path, then run:
  python scripts/check_e2e.py --verify --data <its GPX-Z-data folder> --work <same folder>
"""
# Based on the tariq-project-standards check_e2e.py template.
import argparse, hashlib, json, math, subprocess, sys, tempfile, time
from pathlib import Path

# --- Fill in for this app ----------------------------------------------------------------------------
APP_NAME = 'GPX-Z'
SAMPLE_NAME = 'Made-up loop.gpx'
# A made-up 3 km loop in an empty part of the Scottish Highlands, chosen so earlier use of the app is
# unlikely to have cached tiles there already. Never real or personal data.
CENTRE = (57.0700, -4.9300)
WAIT_S = 90  # How long to wait for tiles; Windows on ARM runs the x64 build under emulation.
# -----------------------------------------------------------------------------------------------------

failures = []


def check(name, ok, detail=''):
    """Print PASS or FAIL for one step and remember failures."""
    print(('PASS ' if ok else 'FAIL ') + name + (f' -- {detail}' if detail and not ok else ''))
    if not ok:
        failures.append(name)


def sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def make_work_folder(path, must_be_empty=True):
    """Use a new temporary folder, or the given one only if it's new or empty, so real files are never touched."""
    if path is None:
        return Path(tempfile.mkdtemp(prefix='check_e2e_'))
    work = Path(path)
    if must_be_empty and work.exists() and any(work.iterdir()):
        sys.exit(f'Work folder must be new or empty: {work}')
    work.mkdir(parents=True, exist_ok=True)
    return work


def sample_gpx():
    """A loop of 60 points around CENTRE with a hill in the middle, one point every 10 s."""
    lat0, lon0 = CENTRE
    pts = []
    for i in range(60):
        a = 2 * math.pi * i / 60
        lat = lat0 + 0.004 * math.sin(a)
        lon = lon0 + 0.008 * math.cos(a)
        ele = 300 + 80 * math.sin(a / 2)
        t = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(1780000000 + i * 10))
        pts.append(f'<trkpt lat="{lat:.6f}" lon="{lon:.6f}"><ele>{ele:.1f}</ele><time>{t}</time></trkpt>')
    return ('<?xml version="1.0" encoding="UTF-8"?>\n'
            '<gpx version="1.1" creator="GPX-Z check" xmlns="http://www.topografix.com/GPX/1/1">\n'
            '<trk><name>Made-up loop</name><trkseg>\n' + '\n'.join(pts) + '\n</trkseg></trk>\n</gpx>\n')


def tile_of(lat, lon, z):
    n = 2 ** z
    x = int((lon + 180) / 360 * n)
    y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)
    return x, y


def route_tiles(data):
    """Cached tiles (zoom 10 or more) that contain the route's centre."""
    found = []
    tiles = Path(data) / 'tiles'
    for z in range(10, 20):
        x, y = tile_of(*CENTRE, z)
        p = tiles / str(z) / str(x) / f'{y}.png'
        if p.is_file():
            found.append(p)
    return found


def wait_for_tiles(data, before):
    deadline = time.time() + WAIT_S
    while time.time() < deadline:
        new = [p for p in route_tiles(data) if p not in before]
        if new:
            return new
        time.sleep(2)
    return []


parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
parser.add_argument('--app', help='GPX-Z executable to start with the sample')
parser.add_argument('--data', help="The app's GPX-Z-data folder (beside the executable in a build)")
parser.add_argument('--work', help='New or empty work folder; default is a new temporary folder')
parser.add_argument('--prepare', action='store_true', help='Only write the sample and print its path')
parser.add_argument('--verify', action='store_true', help='Only check a GPX-Z started separately with the sample')
args = parser.parse_args()
if not args.prepare and not args.data:
    parser.error('--data is needed to find the tile cache')
if not (args.prepare or args.verify or args.app):
    parser.error('give --app, or use --prepare and --verify')

work = make_work_folder(args.work, must_be_empty=not args.verify)
copy = work / SAMPLE_NAME
state = work / 'check_e2e.json'

if args.verify:
    saved = json.loads(state.read_text(encoding='utf-8'))
    orig, before = saved['sha'], [Path(p) for p in saved['before']]
else:
    copy.write_text(sample_gpx(), encoding='utf-8')
    orig = sha(copy)
    before = route_tiles(args.data) if args.data else []
    state.write_text(json.dumps({'sha': orig, 'before': [str(p) for p in before]}), encoding='utf-8')
print(f'Work folder: {work}')

if args.prepare:
    print(f'Sample: {copy}')
    sys.exit(0)

# --- App checks --------------------------------------------------------------------------------------
if before:
    print(f'Note: {len(before)} tile(s) for this area were already cached; only new ones count.')

proc = None
if args.app:
    proc = subprocess.Popen([args.app, str(copy)], cwd=str(Path(args.app).parent))
    time.sleep(3)
    check('App starts and keeps running', proc.poll() is None, f'exit code {proc.returncode}')

new = wait_for_tiles(args.data, before)
check(f'Map shows the opened file (tiles cached for its area within {WAIT_S} s)', bool(new))
for p in new:
    check(f'Tile {p.parent.parent.name}/{p.parent.name}/{p.name} is a PNG image',
          p.read_bytes()[:8] == b'\x89PNG\r\n\x1a\n')
check('The GPX file is unchanged', sha(copy) == orig)
log = Path(args.data) / f'{APP_NAME}.log'
session = log.read_text(encoding='utf-8').rpartition('Session started')[2] if log.is_file() else ''
check('The log records the opened file', f'{SAMPLE_NAME}: ' in session, f'see {log}')
check("The log doesn't show the home folder", bool(session) and str(Path.home()) not in session)

if proc:  # Only when this script started the app; with --verify, whoever started it stops it.
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(10)
        except subprocess.TimeoutExpired:
            proc.kill()
    check('The GPX file is still unchanged after the app closed', sha(copy) == orig)
# -----------------------------------------------------------------------------------------------------

print(f'RESULT: {"FAIL" if failures else "PASS"} ({len(failures)} failed)')
sys.exit(1 if failures else 0)
