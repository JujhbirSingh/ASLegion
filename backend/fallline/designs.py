"""Reads OpenRocket design files (.ork) into Fallline parts.

An .ork file is a zip archive or plain XML. It holds dimensions, materials and added masses, so the
dry mass can be added up from the design. It names motors but does not hold their thrust curves, so
propulsion stays empty for the user to fill in. RocketSerializer does the same conversion through a
Java runtime and the OpenRocket program. This reader needs neither.
"""
from __future__ import annotations

import io
import math
import re
import zipfile
import xml.etree.ElementTree as ET

from .schema import ScenarioProblem

LIMIT = 30_000_000
BODY = ("nosecone", "bodytube", "transition")


def _bad(text):
    return ScenarioProblem([("file", text)])


def _xml(data: bytes) -> ET.Element:
    if data[:2] == b"PK":
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                name = next((i for i in z.infolist() if i.filename.lower().endswith((".ork", ".xml"))), None)
                if name is None or name.file_size > LIMIT:
                    raise _bad("This archive does not hold an OpenRocket design.")
                data = z.read(name)
        except zipfile.BadZipFile as e:
            raise _bad("This file is damaged and cannot be opened.") from e
    elif data[:2] == b"\x1f\x8b":
        import zlib
        d = zlib.decompressobj(31)
        data = d.decompress(data, LIMIT)
    if b"<!DOCTYPE" in data[:4000] or b"<!ENTITY" in data:
        raise _bad("This file uses XML features that are not accepted.")
    try:
        root = ET.fromstring(data)
    except ET.ParseError as e:
        raise _bad("This is not an OpenRocket design file.") from e
    if root.tag != "openrocket" or root.find("rocket") is None:
        raise _bad("This is not an OpenRocket design file.")
    return root


def _num(e, tag, default=None):
    """A number, including OpenRocket's "auto 0.025" and "filled" forms."""
    t = e.findtext(tag)
    if t is None:
        return default
    m = re.search(r"[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?", t)
    return float(m.group()) if m else default


def _material(e, tag="material"):
    m = e.find(tag)
    if m is None:
        return None, None, ""
    try:
        return float(m.get("density")), m.get("type"), (m.text or "").strip()
    except (TypeError, ValueError):
        return None, None, ""


def _tube_volume(ro, t, L):
    ri = 0 if t is None else max(ro - t, 0)
    return math.pi * (ro * ro - ri * ri) * L


def _cone_volume(r1, r2, t, L):
    """Frustum shell: outer solid minus the solid inset by the wall."""
    v = lambda a, b: math.pi * L * (a * a + a * b + b * b) / 3
    return v(r1, r2) - (0 if t is None else v(max(r1 - t, 0), max(r2 - t, 0)))


def _own_mass(e, host_r):
    """Mass and length of one element from its own dimensions and material, or None when a figure is missing."""
    tag = e.tag
    rho, kind, _ = _material(e)
    L = _num(e, "length", 0) or 0
    t = _num(e, "thickness")
    if tag in ("masscomponent", "shockcord", "engineblock") and _num(e, "mass") is not None:
        return _num(e, "mass")
    if rho is None:
        return None if tag not in ("launchlug", "railbutton") else 0.0
    if tag in ("bodytube", "innertube", "tubecoupler", "launchlug", "engineblock", "centeringring", "bulkhead"):
        ro = _num(e, "outerradius", _num(e, "radius", host_r))
        if ro is None:
            return None
        ri = _num(e, "innerradius")
        if tag == "bulkhead":
            return rho * math.pi * ro * ro * L
        if tag == "centeringring":
            return rho * math.pi * (ro ** 2 - (ri or 0) ** 2) * L
        return rho * _tube_volume(ro, t, L)
    if tag == "nosecone":
        r = _num(e, "aftradius", host_r)
        if r is None:
            return None
        filled = "filled" in (e.findtext("thickness") or "")
        shape = (e.findtext("shape") or "").strip()
        k = 1.0 if shape == "conical" else 1.6            # an ogive or ellipsoid shell holds about 1.6 times the cone's
        m = rho * k * _cone_volume(r, 0, None if filled else t, L)
        sr, sl, st = _num(e, "aftshoulderradius", 0), _num(e, "aftshoulderlength", 0), _num(e, "aftshoulderthickness")
        return m + (rho * _tube_volume(sr, st, sl) if sr and sl else 0)
    if tag == "transition":
        a, b = _num(e, "foreradius", host_r), _num(e, "aftradius", host_r)
        return None if a is None or b is None else rho * _cone_volume(a, b, None if "filled" in (e.findtext("thickness") or "") else t, L)
    if tag in ("trapezoidfinset", "ellipticalfinset", "freeformfinset"):
        n = _num(e, "fincount", 0) or 0
        return rho * n * _fin_area(e) * (t or 0)
    if tag in ("parachute", "streamer"):
        area = math.pi / 4 * (_num(e, "diameter", 0) or 0) ** 2 if tag == "parachute" else (_num(e, "striplength", 0) or 0) * (_num(e, "stripwidth", 0) or 0)
        lines = e.find("linematerial")
        m = rho * area
        if lines is not None:
            m += float(lines.get("density", 0)) * (_num(e, "linecount", 0) or 0) * (_num(e, "linelength", 0) or 0)
        return m
    if tag == "shockcord":
        return rho * (_num(e, "cordlength", 0) or 0)
    return 0.0


def _fin_points(e):
    p = e.find("finpoints")
    return [] if p is None else [(float(q.get("x")), float(q.get("y"))) for q in p.findall("point")]


def _fin_area(e):
    if e.tag == "trapezoidfinset":
        return 0.5 * ((_num(e, "rootchord", 0) or 0) + (_num(e, "tipchord", 0) or 0)) * (_num(e, "height", 0) or 0)
    if e.tag == "ellipticalfinset":
        return math.pi / 4 * (_num(e, "rootchord", 0) or 0) * (_num(e, "height", 0) or 0)
    pts = _fin_points(e)
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(pts, pts[1:] + pts[:1]))) / 2 if pts else 0


def _fins(e, host_length, notes, name):
    """A trapezoid with the same root, span, area and sweep. Exact for trapezoidal fins."""
    n = int(_num(e, "fincount", 0) or 0)
    if n < 3 or n > 8:
        notes.append(f"{name}: a set of {n} fins was left out. Between 3 and 8 are supported.")
        return None
    if e.tag == "freeformfinset":
        pts = _fin_points(e)
        root, span = (max(p[0] for p in pts if abs(p[1]) < 1e-9) if pts else 0), max((p[1] for p in pts), default=0)
        sweep = max(0.0, min((p[0] for p in pts if p[1] > 0.98 * span), default=0))
        tip = max(0.0, 2 * _fin_area(e) / span - root) if span else 0
        notes.append(f"{name}: free-form fins were replaced by trapezoids with the same root, span and area.")
    else:
        root, span = _num(e, "rootchord", 0) or 0, _num(e, "height", 0) or 0
        tip, sweep = _num(e, "tipchord", 0) or 0, _num(e, "sweeplength", 0) or 0
        if e.tag == "ellipticalfinset":
            tip = max(0.0, 2 * _fin_area(e) / span - root) if span else 0
            sweep = (root - tip) / 2
            notes.append(f"{name}: elliptical fins were replaced by trapezoids with the same root, span and area.")
    if root <= 0 or span <= 0:
        return None
    pos = e.find("axialoffset") if e.find("axialoffset") is not None else e.find("position")
    off, how = (float(pos.text or 0), pos.get("method") or pos.get("type") or "bottom") if pos is not None else (0.0, "bottom")
    base = -off if how == "bottom" else host_length - off - root if how == "top" else (host_length - root) / 2 - off if how == "middle" else 0.0
    return dict(count=n, root_chord_m=round(root, 5), tip_chord_m=round(tip, 5), span_m=round(span, 5), sweep_m=round(sweep, 5), position_m=round(base, 5))


def read_ork(data: bytes) -> dict:
    root = _xml(data)
    rocket = root.find("rocket")
    stages = [s for s in rocket.findall("subcomponents/stage")]
    if not stages:
        raise _bad("The design has no stages.")
    notes, motors, comps = [], [], []
    total = len(stages)
    outer_r = None
    used = set()

    def key(name):
        k = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:32] or "part"
        n, out = 1, k
        while out in used:
            n += 1
            out = f"{k}-{n}"
        used.add(out)
        return out

    for si, st in enumerate(stages):                     # OpenRocket lists stages and parts from the nose down
        stage_no = total - si
        sname = st.findtext("name") or f"Stage {stage_no}"
        bodies = [e for e in st.findall("subcomponents/*") if e.tag in BODY]
        for e in st.findall("subcomponents/*"):
            if e.tag not in BODY:
                notes.append(f"{sname}: “{e.findtext('name') or e.tag}” was left out. Parts beside the main body must be added here.")
        for bi, e in enumerate(bodies):
            name = (e.findtext("name") or e.tag).strip()[:60]
            L = _num(e, "length", 0) or 0
            if L <= 0:
                continue
            r = _num(e, "aftradius") if e.tag != "bodytube" else _num(e, "radius")
            fore = _num(e, "foreradius")
            if r is None:                                # "auto" without a stored number takes the neighbour's size
                r = next((x for x in (_num(b, "radius", _num(b, "aftradius")) for b in bodies[bi:]) if x), outer_r)
            if r is None:
                raise _bad(f"The diameter of “{name}” is not in the file.")
            outer_r = r
            c = dict(id=key(name), name=name, stage=stage_no, attach="inline", length_m=round(L, 5), diameter_m=round(2 * r, 5), type="tank", shape="cylinder", nose="flat", notes="")
            if e.tag == "nosecone":
                kind = (e.findtext("shape") or "ogive").strip()
                c.update(type="nose", shape="cone" if kind == "conical" else "ogive")
                if kind not in ("conical", "ogive"):
                    notes.append(f"{name}: the {kind} nose is treated as an ogive of the same size.")
            elif e.tag == "transition":
                c.update(type="custom", shape="frustum", top_diameter_m=round(2 * (fore if fore is not None else r), 5))
                if fore is not None and fore > r:
                    c.update(diameter_m=round(2 * r, 5))
            elif stage_no == 1 and total > 1:
                c["type"] = "booster"
            else:
                c["type"] = "core" if total == 1 else "upper"
            rho, _, mat = _material(e)
            if mat:
                c["material"] = dict(name=mat, density_kg_m3=rho)
            mass, missing = 0.0, False
            inner = [(e, r)] + [(x, r) for x in e.iter() if x is not e and x.tag in (
                "innertube", "tubecoupler", "bulkhead", "centeringring", "engineblock", "masscomponent", "shockcord", "parachute", "streamer", "trapezoidfinset", "ellipticalfinset", "freeformfinset", "launchlug", "railbutton")]
            whole = e.find("overridemass")
            if whole is not None and (e.findtext("overridesubcomponentsmass") or e.findtext("overridesubcomponents") or "").strip() == "true":
                mass = float(whole.text)
            else:
                for x, host in inner:
                    o = x.find("overridemass")
                    m = float(o.text) if o is not None else _own_mass(x, host)
                    if m is None:
                        missing = True
                    else:
                        mass += m
            if mass > 0:
                c["dry_mass_kg"] = round(mass, 6)
            if missing:
                notes.append(f"{name}: the mass leaves out pieces whose material or size is not in the file.")
            for x in e.iter():
                if x.tag in ("trapezoidfinset", "ellipticalfinset", "freeformfinset"):
                    f = _fins(x, L, notes, name)
                    if f and "fins" not in c:
                        c["fins"] = f
                    elif f:
                        notes.append(f"{name}: only the first fin set is kept.")
                elif x.tag == "parachute":
                    d, cd = _num(x, "diameter", 0) or 0, _num(x, "cd")
                    if d > 0 and cd is None:
                        cd = 0.8
                        notes.append(f"{name}: the parachute drag coefficient is automatic in the file. 0.8 is used, so check it.")
                    if d > 0 and "parachute" not in c:
                        alt, ev = _num(x, "deployaltitude"), (x.findtext("deployevent") or "").strip()
                        trig = dict(kind="altitude", altitude_m=round(alt, 1), direction="down") if ev == "altitude" and alt else None
                        c["parachute"] = dict(drag_area_m2=round(cd * math.pi / 4 * d * d, 5), **({"trigger": trig} if trig else {}))
                        notes.append(f"{name}: the parachute opens " + (f"at {alt:g} m above the launch site in the design. Here the height counts from sea level, so check it." if trig else f"at “{ev or 'ejection'}” in the design. Set its opening height here."))
                    elif d > 0:
                        notes.append(f"{name}: only the first parachute is kept.")
                elif x.tag == "motormount":
                    for m in x.findall("motor")[:1]:
                        info = dict(part=c["id"], name=f"{(m.findtext('manufacturer') or '').strip()} {(m.findtext('designation') or '').strip()}".strip(), diameter_m=_num(m, "diameter"), length_m=_num(m, "length"))
                        motors.append(info)
                        c["motor"] = dict(method="unknown")
                        c["notes"] = f"Motor named in the design file: {info['name']}."
            comps.append(c)
    comps.reverse()                                      # this app lists parts from the bottom up
    if total > 1:
        notes.append("Stage separation times are not read. Set them in the stage list.")
    if motors:
        notes.append("The file names its motors but holds no thrust curves. Add each curve, for example from a RASP .eng file.")
    return dict(name=(rocket.findtext("name") or "Imported rocket").strip()[:80], stages=total, components=comps, motors=motors, notes=list(dict.fromkeys(notes)),
                designer=(rocket.findtext("designer") or "").strip()[:80])
