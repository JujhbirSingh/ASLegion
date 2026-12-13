"""Writes the Apollo 9 and Starship Flight 15 replays. See orbit_fit.py for the method.

Every time, size, tilt and ascent position below is typed from the named source. What the sources leave out (where on
its orbit the vehicle was) is worked out here, and the records and notes say so.
"""
import json
import math
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from scipy.optimize import fsolve

from orbit_fit import F, FT, J2, MU, NMI, RE, along, burn, elements, gmst, ground, inertial, rates, segment, state

OUT = Path(__file__).resolve().parents[2] / "backend" / "fallline" / "data" / "historical"
SP = "https://www.nasa.gov/wp-content/uploads/static/history/SP-4029/"
clean = lambda x: round(float(x), 6)


def hms(text):
    h, m, s = text.split(":")
    return int(h) * 3600 + int(m) * 60 + float(s)


def geodetic(lat):
    return math.degrees(math.atan(math.tan(math.radians(lat)) / (1 - F) ** 2))


def place(segs, points, t, unix):
    """Latitude, longitude and height at a time, from the orbit or the plotted points."""
    if segs[0]["t_s"] <= t <= segs[-1]["until"]:
        s = [x for x in segs if x["t_s"] <= t][-1]
        return ground(state(s, t)[0], unix + t)
    a = [p for p in points if p["t_s"] <= t][-1]
    b = next((p for p in points if p["t_s"] > t), a)
    f = 0 if a is b else (t - a["t_s"]) / (b["t_s"] - a["t_s"])
    return tuple(a[k] + (b[k] - a[k]) * f for k in ("lat_deg", "lon_deg", "alt_m"))


def curve(a, b, t0, t1, distance, height, n, basis):
    """Points along the great circle from a to b. The two functions give the share of the way and the height."""
    def unit(p):
        la, lo = math.radians(p[0]), math.radians(p[1])
        return np.array([math.cos(la) * math.cos(lo), math.cos(la) * math.sin(lo), math.sin(la)])
    u, v = unit(a), unit(b)
    w = math.acos(u @ v)
    out = []
    for k in range(n + 1):
        x = k / n
        f = distance(x)
        q = (math.sin((1 - f) * w) * u + math.sin(f * w) * v) / math.sin(w)
        out.append(dict(t_s=round(t0 + (t1 - t0) * x, 2), lat_deg=round(math.degrees(math.asin(q[2] / np.linalg.norm(q))), 4), lon_deg=round(math.degrees(math.atan2(q[1], q[0])), 4), alt_m=round(height(x)), alt_basis=basis))
    return out


def save(case):
    for s in case["orbit"]["segments"]:
        for k, v in s.items():
            if isinstance(v, float):
                s[k] = round(v, 9)
    (OUT / f"{case['id']}.json").write_text(json.dumps(case, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(case["id"], len(case["records"]), "records,", len(case["orbit"]["segments"]), "orbit segments")


def apollo9():
    epoch = datetime(1969, 3, 3, 16, tzinfo=timezone.utc).timestamp()
    R0 = 3443.934 * NMI                                      # the source measures apogee and perigee from this sphere
    asc = dict(title="NASA SP-4029, Apollo by the Numbers: Apollo 9 Ascent Phase", url=SP + "Apollo_09d_Ascent_Phase.htm", page="Ascent phase table")
    orb = dict(title="NASA SP-4029, Apollo by the Numbers: Apollo 9 Earth Orbit Phase", url=SP + "Apollo_09e_Earth_Orbit_Phase.htm", page="Earth orbit phase table")
    tim = dict(title="NASA SP-4029, Apollo by the Numbers: Apollo 9 Timeline", url=SP + "Apollo_09f_Timeline.htm", page="Timeline")
    ent = dict(title="NASA SP-4029, Apollo by the Numbers: Entry, Splashdown and Recovery", url=SP + "Apollo_18-40_Entry_Splashdown_and_Recovery.htm", page="Apollo 9 column")
    imp = dict(title="NASA SP-4029, Apollo by the Numbers: Saturn Stage Earth Impact", url=SP + "Apollo_18-22_Saturn_Stage_Earth_Impact.htm", page="Apollo 9 column")
    table = [("0:00:00.67", .032, 28.4470, -80.6041, "Lift-off"), ("0:01:08.2", 4.243, 28.4545, -80.5794, "Mach 1"), ("0:01:25.5", 7.429, 28.4666, -80.5369, "Greatest air load"), ("0:02:14.34", 22.459, 28.5720, -80.1602, "First stage centre engine off"),
             ("0:02:42.76", 34.808, 28.7071, -79.6718, "First stage outer engines off"), ("0:02:43.45", 35.144, 28.7111, -79.6571, "First stage separates"), ("0:08:56.22", 100.735, 31.6261, -65.0422, "Second stage engines off"),
             ("0:08:57.18", 100.794, 31.6343, -64.9786, "Second stage separates"), ("0:11:04.66", 103.156, 32.4266, -55.9293, "Third stage engine off"), ("0:11:14.66", 103.154, 32.4599, -55.1658, "Orbit insertion")]
    pts = [dict(t_s=round(hms(t), 2), lat_deg=round(geodetic(la), 4), lon_deg=lo, alt_m=round(h * NMI), alt_basis="published") for t, h, la, lo, _ in table]

    # The published state at orbit insertion.
    t0 = pts[-1]["t_s"]
    r = inertial(pts[-1]["lat_deg"], pts[-1]["lon_deg"], 103.154 * NMI, epoch + t0)
    up = r / np.linalg.norm(r)
    east = np.cross([0, 0, 1], up)
    east /= np.linalg.norm(east)
    direction = lambda fpa, head: math.sin(math.radians(fpa)) * up + math.cos(math.radians(fpa)) * (math.sin(math.radians(head)) * east + math.cos(math.radians(head)) * np.cross(up, east))
    first = elements(r, 25569.78 * FT * direction(-.0058, 87.412))
    print("insertion: apogee %.1f, perigee %.1f n mi, tilt %.3f" % ((first["a"] * (1 + first["e"]) - R0) / NMI, (first["a"] * (1 - first["e"]) - R0) / NMI, math.degrees(first["i"])))

    burns = [("5:59:06.3", 127.6, 111.3, 32.56, "First service engine burn"), ("22:13:54.36", 192.5, 110.7, 33.46, "Second service engine burn"), ("25:22:19.15", 274.9, 112.6, 33.82, "Third service engine burn"), ("28:25:09.24", 275.0, 112.4, 33.82, "Fourth service engine burn"),
             ("49:47:45.97", 274.6, 112.1, 33.97, "Lunar module engine fired while docked"), ("54:26:55.53", 131.0, 125.9, 33.61, "Fifth service engine burn"), ("123:25:08.4", 123.1, 108.5, 33.62, "Sixth service engine burn"), ("169:39:25.26", 253.2, 100.7, 33.51, "Seventh service engine burn")]
    # The published state at entry, run back to the end of the deorbit burn.
    te, tb = hms("240:44:10.2"), hms("240:31:26.58")
    q = inertial(33.52, -99.05, 400000 * FT, epoch + te)
    up = q / np.linalg.norm(q)
    east = np.cross([0, 0, 1], up)
    east /= np.linalg.norm(east)
    last = segment(te, elements(q, 25894 * FT * direction(-1.74, 99.26)), "After the deorbit burn", 240.0 * NMI, -4.2 * NMI)
    for k, w in (("mean_deg", "mean_rate"), ("node_deg", "node_rate"), ("perigee_deg", "perigee_rate")):
        last[k] = (last[k] + last[w] * (tb - te)) % 360
    last["t_s"] = tb
    goal = state(last, tb)[0]

    def chain(speed, drift, turn):
        segs, steps = [], []
        def add(t, el, label, ap, pe, extra=0.0):
            s = segment(t, el, label, ap * NMI, pe * NMI, speed)
            s["node_rate"] += drift / 86400
            s["perigee_rate"] += extra / 86400
            s["mean_rate"] -= extra / 86400
            segs.append(s)
        add(t0, first, "After orbit insertion", 100.74, 99.68)
        for k, (tt, ap, pe, inc, label) in enumerate(burns):
            a, b = state(segs[-1], hms(tt))
            rr, vv = burn(a, b, R0 + ap * NMI, R0 + pe * NMI, math.radians(inc))
            steps.append((np.linalg.norm(rr) - np.linalg.norm(a)) / 1000)
            add(hms(tt), elements(rr, vv), label, ap, pe, turn if k == len(burns) - 1 else 0.0)
        return segs, steps

    def miss(x):
        a = state(chain(*x)[0][-1], tb)
        g = along(*a, goal)
        return [math.degrees(g[0]), math.degrees(g[1]), (np.linalg.norm(a[0]) - np.linalg.norm(goal)) / 5e4]

    found = []
    for s in np.arange(.997, 1.0031, .0005):
        for d in (-2, 0, 2):
            for w in (-15, 0, 15):
                x, _, ok, _ = fsolve(miss, [s, d, w], full_output=True)
                if ok == 1 and abs(x[2]) < 40:
                    found.append(tuple(x))
    speed, drift, turn = min(found, key=lambda x: abs(x[0] - 1) / .001 + abs(x[1]) / 2 + abs(x[2]) / 20)
    segs, steps = chain(speed, drift, turn)
    revs = sum((b["t_s"] - a["t_s"]) * (a["mean_rate"] + a["perigee_rate"]) / 360 for a, b in zip(segs, [*segs[1:], last]))
    print("fit: speed x%.5f, plane drift %+.2f deg/day, perigee drift %+.1f deg/day on the last orbit, %.1f revolutions" % (speed, drift, turn, revs), "height steps km", np.round(steps, 1))
    segs.append(last)
    for s, n in zip(segs, [*segs[1:], None]):
        s["until"] = n["t_s"] if n else te
    segs[-1]["until"] = te
    down = hms("241:00:54")
    entry = curve((33.52, -99.05), (23.22, -67.98), te, down, lambda x: (x - x ** 3.6 / 3.6) / (1 - 1 / 3.6), lambda x: 121920 * (1 - x) ** 1.3, 24, "illustrative")
    entry[0]["alt_basis"] = entry[-1]["alt_basis"] = "published"
    pts += entry

    recs = []
    def rec(id_, kind, title, t, note, src, phase="flight", cls=None, at=None, basis=None, accuracy=None, text=None):
        g = at if at else place(segs, pts, t, epoch)
        in_orbit = segs[0]["t_s"] < t <= te - 1 if t is not None else False
        b = basis or ("calculated" if in_orbit else "interpolated")
        recs.append(dict(id=id_, type=kind, title=title, t_s=None if t is None else round(t, 2), time_text=text or f"GET {int(t // 3600):03d}:{int(t % 3600 // 60):02d}:{int(t % 60):02d}", lat_deg=round(g[0], 3), lon_deg=round(g[1], 3), alt_m=round(g[2]), position_basis=b,
                         accuracy=accuracy or ("Worked out from the published size and tilt of the orbit. It can be thousands of kilometres out." if b == "calculated" else "The source gives a time only."), note=note, source=src, phase=phase, **({"cls": cls} if cls else {})))
    for k, (t, h, la, lo, name) in enumerate(table):
        rec(f"a-asc-{k}", "path_point", name, hms(t), f"Published position in the ascent table: {h:g} nautical miles up, {abs(lo):g}° west.", asc, at=(geodetic(la), lo, h * NMI), basis="published", accuracy="Published to 0.0001° and 0.001 nautical miles")
    E = "event"
    for row in [
        ("a-tower", "Launch escape tower jettisoned", "0:03:18.3", "The tower is no longer needed once the vehicle is above most of the air.", tim),
        ("a-sep", "Apollo separates from the third stage", "2:41:16", "The command and service module pulls away, then turns to face the lunar module, which is still inside the third stage.", tim),
        ("a-dock", "First docking with the lunar module", "3:01:59.3", "The first flight of a crewed lunar module begins. Apollo docks with it while it is still attached to the third stage.", tim),
        ("a-eject", "Apollo and the lunar module leave the third stage", "4:08:09", "The docked pair is released from the third stage, which is later sent out of Earth orbit.", tim),
        ("a-sps1", "First service engine burn", "5:59:06.3", "Published orbit afterwards: 127.6 by 111.3 nautical miles, tilted 32.56°.", orb),
        ("a-sps2", "Second service engine burn", "22:13:54.36", "Published orbit afterwards: 192.5 by 110.7 nautical miles, tilted 33.46°.", orb),
        ("a-sps3", "Third service engine burn", "25:22:19.15", "Published orbit afterwards: 274.9 by 112.6 nautical miles, tilted 33.82°.", orb),
        ("a-sps4", "Fourth service engine burn", "28:25:09.24", "Published orbit afterwards: 275.0 by 112.4 nautical miles, tilted 33.82°.", orb),
        ("a-dps", "Lunar module engine fired while docked", "49:47:45.97", "A 6 minute firing of the descent engine with the two craft joined. Published orbit afterwards: 274.6 by 112.1 nautical miles.", orb),
        ("a-sps5", "Fifth service engine burn", "54:26:55.53", "Brings the orbit down for the rendezvous. Published orbit afterwards: 131.0 by 125.9 nautical miles.", orb),
        ("a-eva", "Spacewalk outside the lunar module", "73:07:00", "The lunar module pilot stands on the porch and tests the Moon suit and backpack.", tim),
        ("a-undock", "Lunar module undocks", "92:39:36", "The two craft fly separately. The lunar module is not drawn on its own path.", tim),
        ("a-stage", "Lunar module drops its descent stage", "96:16:06.54", "The source gives this as the approximate time of descent stage jettison.", tim),
        ("a-redock", "Lunar module docks again", "99:02:26", "The ascent stage returns after more than six hours apart.", tim),
        ("a-lmjet", "Lunar module ascent stage jettisoned", "101:22:45", "Its engine is then burned until the propellant runs out.", tim),
        ("a-sps6", "Sixth service engine burn", "123:25:08.4", "Published orbit afterwards: 123.1 by 108.5 nautical miles.", orb),
        ("a-sps7", "Seventh service engine burn", "169:39:25.26", "Published orbit afterwards: 253.2 by 100.7 nautical miles.", orb),
        ("a-deorbit", "Deorbit burn", "240:31:26.58", "The eighth service engine burn, after 151 orbits. It came one orbit later than planned because of weather in the recovery area.", orb),
        ("a-smsep", "Service module separates", "240:36:03.8", "The command module goes on alone and turns its heat shield forward.", tim),
        ("a-black", "Radio blackout starts", "240:47:01", "Hot gas around the capsule blocks radio until 240:50:43.", tim),
        ("a-drogue", "Drogue parachutes open", "240:55:07.8", "The main parachutes follow at 240:55:59.", tim),
    ]:
        rec(row[0], E, row[1], hms(row[2]), row[3], row[4], cls="mission")
    rec("a-entry", "path_point", "Entry", te, "Published entry position, at 25,894 ft/s and 1.74° below the horizontal.", ent, at=(33.52, -99.05, 121920), basis="published", accuracy="Published to 0.01° (about 1 km). The height is the usual 400,000 ft entry height.")
    rec("a-splash", "recovery", "Splashdown", down, "Estimated by the source as 23.22° north, 67.98° west, about 2.7 nautical miles from the target and 3 from the recovery ship USS Guadalcanal.", ent, at=(23.22, -67.98, 0), basis="published", accuracy="Estimated position, published to 0.01° (about 1 km)")
    rec("a-s1c", "impact_estimate", "First stage impact", 536.436, "A theoretical impact in the source, 346.6 nautical miles downrange.", imp, at=(30.183, -74.238, 0), basis="published", accuracy="Theoretical, not observed")
    rec("a-s2", "impact_estimate", "Second stage impact", 1205.346, "A theoretical impact in the source, 2,413 nautical miles downrange.", imp, at=(31.4618, -34.0408, 0), basis="published", accuracy="Theoretical, not observed")
    recs.sort(key=lambda r: r["t_s"])
    step = max(abs(x) for x in steps)
    save(dict(
        id="apollo9", name="Apollo 9", date="3 to 13 March 1969", summary="Ten days in Earth orbit: a Saturn V launch, the first crewed flight of the lunar module, eight service engine burns and the return to the Atlantic.",
        time_style="T+", epoch_utc="1969-03-03T16:00:00Z", start_s=0, end_s=round(down) + 60, default_speed=10, vehicle_label="Apollo 9",
        models=[dict(until_s=163.45, url="/models/saturn_v.glb", length_m=110.6, label="Saturn V"), dict(until_s=198.3, url="/models/saturn_v_2.glb", length_m=68.5, label="Saturn V without its first stage"), dict(until_s=537.18, url="/models/saturn_v_2b.glb", length_m=57.8, label="Saturn V without its first stage"),
                dict(until_s=hms("2:41:16"), url="/models/saturn_v_3.glb", length_m=32.9, label="Third stage and Apollo"), dict(until_s=hms("3:01:59.3"), url="/models/apollo_csm.glb", length_m=11.03, label="Apollo"), dict(until_s=hms("92:39:36"), url="/models/apollo_docked.glb", length_m=17.82, label="Apollo and lunar module"),
                dict(until_s=hms("240:36:03.8"), url="/models/apollo_csm.glb", length_m=11.03, label="Apollo"), dict(until_s=down + 60, url="/models/apollo_cm.glb", length_m=2.73, label="Apollo capsule", tail_first=True)],
        model_note="The models are from NASA’s 3D library, cut where the stages parted. From the first docking until 4 h 8 min the pair was still attached to the third stage, which is not drawn. After the second docking only Apollo is drawn. The direction each model points in is illustrative.",
        paths=[dict(id="vehicle", label="Launch and return", role="vehicle", points=pts, source=asc,
                    note="The launch joins the published ascent points. The return joins the published entry and splashdown positions with a plain smooth curve, so the shape and heights between those two are illustrative.")],
        orbit=dict(segments=segs, source=orb, note=f"The size and tilt of the orbit after each burn are published. Where Apollo was along it is not, so it is calculated: from the published state at insertion, using Earth’s gravity with its equatorial bulge, and fitted to end at the published entry state. The fit changes the orbital speed by {abs(speed - 1) * 100:.2f}% and turns the plane by {abs(drift):.1f}° a day beyond that gravity, to stand in for drag, venting and sideways burns that are not published. In the middle of the flight the place along the orbit can be thousands of kilometres out, and the height can step by up to {step:.0f} km at a burn."),
        end_of_path_note="Splashdown. The path ends here.", records=recs, coverage="Records are the main events, the ascent table and the published impacts and landing. The source lists many more crew activities.",
        practice=dict(mass_kg=None, note="Nothing like this happened on Apollo 9."), home=dict(lat_deg=20, lon_deg=-60, range_m=1.9e7)))


def starship15():
    epoch = datetime(2026, 11, 13, 22, 47, 36, tzinfo=timezone.utc).timestamp()
    wiki = dict(title="Starship flight 15, Wikipedia, citing SpaceX and J. McDowell", url="https://en.wikipedia.org/wiki/Starship_flight_15", page="Flight timeline and infobox")
    gcat = dict(title="GCAT, J. McDowell, launch 2026-256 and site STB", url="https://planet4589.org/space/gcat/", page="Launch and site lists")
    pad = (25.9964, -97.1536)
    seco, b0, b1, d1, te, down = hms("0:08:09"), hms("0:26:10"), hms("0:26:30"), hms("21:36:07"), hms("22:10:46"), hms("22:32:28")
    inc, node0, reach = math.radians(30.5), math.radians(175.9), 1800e3
    # The 18 s insertion burn added about 92 m/s at the top of the first ellipse, which fixes its low point.
    ra, rp = RE + 278e3, RE + 276e3
    v = math.sqrt(MU * (2 / ra - 2 / (ra + rp))) - 92
    a1 = 1 / (2 / ra - v * v / MU)
    e1 = ra / a1 - 1
    n1, _, w1 = rates(a1, e1, inc)
    u_pad = math.pi - math.asin(math.sin(math.radians(pad[0] - .15)) / math.sin(inc))
    M0 = math.pi - n1 * (b1 - seco)
    E = fsolve(lambda x: x - e1 * np.sin(x) - M0, M0)[0]
    nu0 = 2 * math.atan2(math.sqrt(1 + e1) * math.sin(E / 2), math.sqrt(1 - e1) * math.cos(E / 2))
    s1 = segment(seco, dict(a=a1, e=e1, i=inc, node=node0, w=u_pad + reach / RE - nu0, M=M0), "First ellipse, before the insertion burn", 278e3, a1 * (1 - e1) - RE)
    r, vel = state(s1, b1)
    s2 = segment(b1, elements(*burn(r, vel, ra, rp, inc)), "Working orbit", 278e3, 276e3)
    # After the deorbit burn: an ellipse that comes down to 120 km at the published time of entry.
    r, vel = state(s2, d1)
    R = np.linalg.norm(r)

    def after(low):
        top = R + 50
        return segment(d1, elements(*burn(r, vel, top, RE + low, inc, rising=False)), "After the deorbit burn", top - RE, low)
    low = fsolve(lambda x: ground(state(after(float(x[0])), te)[0], epoch + te)[2] / 1e3 - 120, [60e3])[0]
    s3 = after(low)
    segs = [s1, s2, s3]
    for s, u in zip(segs, (b1, d1, te)):
        s["until"] = u
    g0, ge = ground(state(s1, seco)[0], epoch + seco), ground(state(s3, te)[0], epoch + te)
    print("starship: first ellipse low point %.0f km, engine cutoff at" % ((a1 * (1 - e1) - RE) / 1e3), np.round(g0, 2), "entry at", np.round(ge, 2), "low point after deorbit %.0f km" % (low / 1e3), "burn %.0f m/s" % (np.linalg.norm(vel) - np.linalg.norm(state(s3, d1)[1])))
    up = curve(pad, g0[:2], 0, seco, lambda x: x ** 2.3, lambda x: g0[2] * (1 - (1 - x) ** 2.0) * (1 - .25 * math.sin(math.pi * x)), 24, "illustrative")
    back = curve(ge[:2], pad, te, down, lambda x: (x - x ** 3.8 / 3.8) / (1 - 1 / 3.8), lambda x: 80 + (ge[2] - 80) * (1 - x) ** 1.2, 30, "illustrative")
    up[0]["alt_basis"] = back[-1]["alt_basis"] = "published"
    pts = up + back
    recs = []

    def rec(id_, kind, title, t, note, at=None, basis=None, accuracy=None, src=wiki, cls="mission"):
        g = at or (None if at is False else place(segs, pts, t, epoch))
        b = basis or ("calculated" if seco <= t <= te else "interpolated")
        recs.append(dict(id=id_, type=kind, title=title, t_s=t, time_text=f"T+{int(t // 3600):02d}:{int(t % 3600 // 60):02d}:{int(t % 60):02d}", lat_deg=round(g[0], 3) if g else None, lon_deg=round(g[1], 3) if g else None, alt_m=round(g[2]) if g else None, position_basis=b,
                         accuracy=accuracy or ("Worked out from the published orbit and times. It can be hundreds of kilometres out." if b == "calculated" else "The source gives a time only, and the path here is illustrative." if b == "interpolated" else None), note=note, source=src, phase="flight", **({"cls": cls} if kind == "event" else {})))
    rec("s-lift", "path_point", "Lift-off from Starbase, Pad 2", 0, "22:47:36 UTC on 13 November 2026, with Booster 22 and Ship 42.", at=(*pad, 0), basis="published", accuracy="Site position from the catalogue, to 0.0001°", src=gcat)
    for id_, title, t, note in [
        ("s-maxq", "Engines throttle down for the greatest air load", "0:00:58", "The moment of greatest stress on the vehicle."),
        ("s-stage", "Hot staging", "0:02:21", "The ship lights its engines while still attached, then the two stages part. Most booster engines had shut down two seconds earlier."),
        ("s-seco", "Ship engines off", "0:08:09", "The ship is on an ellipse that would bring it back to the air on its own."),
        ("s-insert", "Burn into orbit", "0:26:30", "One engine for about 18 seconds, about 92 m/s. The orbit becomes 276 by 278 km, tilted 30.5°."),
        ("s-deploy", "Starlink release starts", "0:35:01", "26 Starlink V3 satellites leave the ship over the next 43 minutes."),
        ("s-deployed", "Starlink release ends", "1:17:40", "All 26 satellites are out."),
        ("s-check1", "Early Hawaii return check passed", "1:27:46", "The first chance to come down early is declined."),
        ("s-check2", "Mid Chile return check passed", "7:15:35", "The second chance to come down early is declined."),
        ("s-check3", "Final Hawaii return check passed", "20:41:55", "The ship is cleared to come home to the launch tower."),
        ("s-deorbit", "Deorbit burn", "21:36:07", "A 10 second burn lowers the orbit into the air."),
        ("s-entry", "Ship reaches the air", "22:10:46", "The source gives the time. The height is not given and is taken as 120 km here."),
        ("s-trans", "Ship slows to about the speed of sound", "22:29:34", "It goes below the speed of sound at 22:30:13."),
        ("s-flip", "Landing burn and flip", "22:32:16", "The ship turns upright for the last 12 seconds."),
    ]:
        rec(id_, "event", title, hms(t), note)
    rec("s-back", "event", "Booster starts back to the launch site", hms("0:02:26"), "32 of 33 engines relit. The burn ended at T+3:02. The booster’s path is not published, so it is not drawn.", at=False, basis="none")
    rec("s-boost", "event", "Booster lands offshore and is destroyed", hms("0:06:35"), "The catch was called off. The booster hovered just above the Gulf, shut down, and was destroyed by its flight termination system. Its position is not published.", at=False, basis="none", cls="breakup")
    rec("s-catch", "recovery", "Ship caught by the launch tower", down, "The first recovery of a Starship upper stage from orbit, back at Pad 2 after about 14 orbits.", at=(*pad, 0), basis="published", accuracy="Site position from the catalogue, to 0.0001°")
    recs.sort(key=lambda r: r["t_s"])
    save(dict(
        id="starship15", name="Starship Flight 15", date="13 and 14 November 2026", summary="Booster 22 and Ship 42: launch from Starbase, about 14 orbits, the release of 26 Starlink satellites, and the ship’s return to the launch tower.",
        time_style="T+", epoch_utc="2026-11-13T22:47:36Z", start_s=0, end_s=round(down) + 30, default_speed=10, vehicle_label="Starship",
        models=[dict(until_s=141, url="/models/starship_stack.glb", length_m=124.4, label="Starship and Super Heavy"), dict(until_s=down + 60, url="/models/starship_ship.glb", length_m=52.5, label="Ship 42")],
        model_note="“SpaceX Starship Block 3” by Clarence365 on Sketchfab, licensed CC BY 4.0, split into its two stages. It is a fan-made model, not an official one. The direction it points in is illustrative; the real ship re-entered belly first.",
        model_credit=dict(text="Model by Clarence365, CC BY 4.0, split into stages and simplified", url="https://sketchfab.com/3d-models/spacex-starship-block-3-6f6c6f88a3eb4b4d822fdca66733fbb2"),
        paths=[dict(id="vehicle", label="Launch and return", role="vehicle", points=pts, source=wiki, note="No positions are published for the climb or the return. Both are plain smooth curves between the launch site and the calculated orbit, timed to the published events. Their shape and heights are illustrative.")],
        orbit=dict(segments=segs, source=wiki, note="The size and tilt of the orbit and the burn times are published. The direction of the orbit’s plane is taken from the later tracking of the 26 Starlinks it released. Where the ship was along the orbit is calculated, assuming it stopped its engines about 1,800 km from the pad. That places the ship at entry west of Hawaii. Positions can be hundreds of kilometres out."),
        end_of_path_note="Caught by the launch tower. The path ends here.", records=recs, coverage="Records are the published flight timeline. The booster’s path and landing position are not published, so they are listed but not mapped.",
        practice=dict(mass_kg=None, note="Nothing like this happened to Ship 42."), home=dict(lat_deg=15, lon_deg=-115, range_m=1.9e7)))


if __name__ == "__main__":
    apollo9()
    starship15()
