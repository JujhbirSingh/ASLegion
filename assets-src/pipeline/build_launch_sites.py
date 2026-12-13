"""Builds the list of orbital launch sites from GCAT (J. McDowell, planet4589.org/space/gcat, CC BY).

Run:  python build_launch_sites.py <folder with sites.tsv and launch.tsv from GCAT>
A place that the catalogue lists under several codes over the years becomes one entry here. Launch counts are every
attempt to reach orbit or beyond, including failures. Space centres without orbital launches are added by hand, with the
page their position was read from.
"""
import collections
import json
import sys
from pathlib import Path

SRC = Path(sys.argv[1])
OUT = Path(__file__).resolve().parents[2] / "backend" / "fallline" / "data" / "launch_sites.json"
# name, country, kind, catalogue codes. The first code gives the position.
PLACES = [
    ("Kennedy Space Center", "United States", "ground", "KSC"), ("Cape Canaveral", "United States", "ground", "CC SPFLA SPFL"), ("Vandenberg", "United States", "ground", "VSFBS VS V VSFB PA"),
    ("Starbase", "United States", "ground", "STB"), ("Wallops Island", "United States", "ground", "MARS WI WIMB"), ("Kodiak, Alaska", "United States", "ground", "PSCA KLC"), ("Kauai, Hawaii", "United States", "ground", "KAU"),
    ("Edwards Air Force Base", "United States", "air", "EAFB"), ("Mojave", "United States", "air", "MHV"), ("China Lake", "United States", "air", "NOTS"), ("Kwajalein and Omelek", "Marshall Islands", "ground", "KMR"),
    ("Guiana Space Centre, Kourou", "French Guiana", "ground", "CSG"), ("Alcântara", "Brazil", "ground", "ALCA"), ("Baikonur", "Kazakhstan", "ground", "GIK-5 NIIP-5"), ("Plesetsk", "Russia", "ground", "GIK-1 NIIP-53 GNIIPV GNIIP"),
    ("Vostochny", "Russia", "ground", "VOST"), ("Svobodny", "Russia", "ground", "GIK-2"), ("Kapustin Yar", "Russia", "ground", "GTsP-4 GTsMP-4"), ("Yasny (Dombarovsky)", "Russia", "ground", "YAS"), ("Barents Sea submarines", "Russia", "sea", "BLA"),
    ("Jiuquan", "China", "ground", "JQ"), ("Xichang", "China", "ground", "XSC"), ("Taiyuan", "China", "ground", "TYSC"), ("Wenchang", "China", "ground", "WEN"), ("Hainan Commercial Launch Site", "China", "ground", "HCSLS"),
    ("Yellow Sea launch zone", "China", "sea", "HHAI"), ("Yangjiang sea launch area", "China", "sea", "YJ"), ("East China Sea launch zone", "China", "sea", "ECS"),
    ("Satish Dhawan, Sriharikota", "India", "ground", "SHAR SDSC"), ("Tanegashima", "Japan", "ground", "TNSC"), ("Uchinoura (Kagoshima)", "Japan", "ground", "USC KASC"), ("Spaceport Kii", "Japan", "ground", "KII"),
    ("Naro", "South Korea", "ground", "NARO"), ("Jeju barge site", "South Korea", "sea", "JEJU"), ("Sohae", "North Korea", "ground", "SOHAE"), ("Tonghae", "North Korea", "ground", "TONGH"), ("Semnan", "Iran", "ground", "SEM"), ("Shahroud", "Iran", "ground", "SHAHR"),
    ("Palmachim", "Israel", "ground", "PALB"), ("Mahia Peninsula", "New Zealand", "ground", "MAHIA"), ("Woomera", "Australia", "ground", "WOO"), ("Bowen", "Australia", "ground", "BOWEN"), ("Sea Launch area, Kiritimati", "Pacific Ocean", "sea", "KLA"),
    ("San Marco platform", "Kenya", "ground", "SMLC"), ("Hammaguir", "Algeria", "ground", "HMG"), ("Andøya", "Norway", "ground", "AND"), ("Gando, Gran Canaria", "Spain", "air", "GANC"), ("Spaceport Cornwall, Newquay", "United Kingdom", "air", "NEWQ"),
]
WIKI = "https://en.wikipedia.org/wiki/"
CENTRES = [
    ("Johnson Space Center", "United States", 29.5583, -95.0889, "Mission control and astronaut training for NASA’s crewed flights. Nothing is launched from here.", "Johnson_Space_Center"),
    ("Marshall Space Flight Center", "United States", 34.6508, -86.6728, "NASA’s centre for rocket engines and launch vehicles.", "Marshall_Space_Flight_Center"),
    ("Goddard Space Flight Center", "United States", 38.9922, -76.8525, "NASA centre that builds and runs science satellites.", "Goddard_Space_Flight_Center"),
    ("Jet Propulsion Laboratory", "United States", 34.2, -118.1717, "Builds and runs NASA’s robotic missions to other planets.", "Jet_Propulsion_Laboratory"),
    ("ESA mission control, Darmstadt", "Germany", 49.8711, 8.6228, "The European Space Agency’s main mission control centre.", "European_Space_Operations_Centre"),
    ("ESTEC, Noordwijk", "Netherlands", 52.2172, 4.4214, "The European Space Agency’s main development and test centre.", "European_Space_Research_and_Technology_Centre"),
    ("Gagarin Cosmonaut Training Center", "Russia", 55.8745, 38.115, "Where cosmonauts train.", "Yuri_Gagarin_Cosmonaut_Training_Center"),
    ("Beijing Aerospace Flight Control Center", "China", 40.0720, 116.2571, "Mission control for China’s crewed flights.", "Beijing_Aerospace_Flight_Control_Center"),
    ("Tsukuba Space Center", "Japan", 36.0658, 140.1298, "Operations centre of Japan’s space agency.", "Tsukuba_Space_Center"),
]


def table(name):
    rows = [x.rstrip("\n").split("\t") for x in open(SRC / name, encoding="utf8")]
    head = [x.strip("# ") for x in rows[0]]
    return [dict(zip(head, (c.strip() for c in r))) for r in rows[1:] if not r[0].startswith("#")], rows[1][0].strip("# ")


def slug(s):
    return "".join(c if c.isascii() and c.isalnum() else "-" for c in s.lower()).strip("-").replace("--", "-")


sites, _ = table("sites.tsv")
launches, stamp = table("launch.tsv")
sites = {s["Site"]: s for s in sites}
orbital = collections.defaultdict(list)
for x in launches:
    if x["LaunchCode"][:1] in ("O", "D"):
        orbital[x["Launch_Site"].rstrip("?")].append(x)
used, out = set(), []
date = lambda x: " ".join(x["Launch_Date"].split()[:3]).rstrip("?")
for name, country, kind, codes in PLACES:
    codes = codes.split()
    used.update(codes)
    rows = sorted((x for c in codes for x in orbital[c]), key=lambda x: float(x["Launch_JD"]))
    s = sites[codes[0]]
    out.append(dict(id=slug(name), name=name, country=country, kind=kind, lat_deg=float(s["Latitude"]), lon_deg=float(s["Longitude"]), error_deg=float(s["Error"]), launches=len(rows), first=date(rows[0]), last=date(rows[-1]), last_year=int(date(rows[-1])[:4]),
                    rockets=[n for n, _ in collections.Counter(x["LV_Type"] for x in rows[-200:]).most_common(3)], codes=codes, note=None, url="https://planet4589.org/space/gcat/data/tables/sites.html"))
assert set(orbital) <= used, set(orbital) - used
total = sum(x["launches"] for x in out)
assert total == sum(map(len, orbital.values()))
out.sort(key=lambda x: -x["launches"])
out += [dict(id=slug(n), name=n, country=c, kind="centre", lat_deg=la, lon_deg=lo, error_deg=0.01, launches=0, first=None, last=None, last_year=None, rockets=[], codes=[], note=t, url=WIKI + u) for n, c, la, lo, t, u in CENTRES]
OUT.write_text(json.dumps(dict(source="GCAT, J. McDowell, planet4589.org/space/gcat, CC BY", updated=stamp, launches=total, sites=out), indent=1, ensure_ascii=False) + "\n", encoding="utf8")
print(len(out), "places,", total, "launches,", stamp)
for x in out:
    print(x["name"], x["launches"], x["last"], x["rockets"])
