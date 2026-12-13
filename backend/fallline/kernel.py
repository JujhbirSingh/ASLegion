"""Compiled equations of motion, integrator and event search.

Frames
  ECI   Earth-centred, not rotating. Equals ECEF at t = 0. All states are integrated here,
        so Coriolis and centrifugal terms never appear explicitly.
  ECEF  Earth-centred, rotating about +z at OMEGA. WGS 84 ellipsoid.
  body  +x towards the nose, +y right, +z down (right-handed). Positions along the vehicle are
        measured forward from the base of the complete vehicle.

State y (15): r(3) m, v(3) m/s in ECI; q(4) scalar-first, body to ECI; w(3) rad/s body rate
relative to ECI in body axes; wall temperature K; absorbed stagnation heat load J/m2.

Rotation uses the open-system form of the angular momentum balance
  I dw/dt = M - w x (I w) - (dI/dt) w - mdot * re x (w x re)
where re runs from the centre of mass to the nozzle exit and mdot > 0 is outflow.
"""
from __future__ import annotations

import numpy as np
from numba import njit

from .constants import (COLLISION_DIAMETER, AVOGADRO, GAMMA, M0, OMEGA_EARTH, R_AIR,
                        STEFAN_BOLTZMANN, SUTHERLAND_BETA, SUTHERLAND_S, WGS84_A)

NY = 15
jit = njit(cache=True, nogil=True, error_model="numpy")

# Time table columns (one row per node, linear between nodes)
T_, MASS, CGX, CGY, CGZ, IXX, IYY, IZZ, IXY, IXZ, IYZ = range(11)
FX, FY, FZ, AX, AY, AZ, MX, MY, MZ, NX, NY_, NZ, MDOT, XE, TURN = range(11, 26)      # TURN: commanded angle from the launch direction, rad
NT = 26

# Float parameters
(P_GM, P_J2, P_OMEGA, P_A, P_E2, P_GROUND,
 P_S, P_L, P_XREF, P_CLP, P_SWET, P_LEN, P_KD, P_KN,
 P_CDA, P_TOPEN, P_TFILL, P_XCHUTE,
 P_RN, P_EMIS, P_RCT, P_KSG, P_TENV,
 P_WN, P_ZETA, P_GIMBAL, P_XGIMBAL, P_RCS, P_TKICK, P_DTKICK, P_KICK,
 P_DX, P_DY, P_DZ, P_EX, P_EY, P_EZ, P_DIAM, P_YAWDAMP, P_KIDOT, P_KJET) = range(41)
NP = 41
# Integer parameters
I_ROT, I_HEAT, I_CTRL, I_VARMASS, I_AERO, I_COOL = range(6)
NI = 6
# Limits checked during flight; a limit of inf is off
L_Q, L_AX, L_LAT, L_QA, L_TEMP, L_MOM = range(6)
NL = 6
# Diagnostic columns
DIAG = ["lat_deg", "lon_deg", "alt_m", "vn", "ve", "vd", "speed", "vrel", "mach", "q_pa", "alpha_deg",
        "beta_deg", "reynolds", "knudsen", "temp_k", "pressure_pa", "density", "wind_e", "wind_n",
        "mass", "thrust", "ax_g", "lat_g", "drag_n", "lift_n", "moment_nm", "heat_flux", "wall_k",
        "heat_load", "yaw_deg", "pitch_deg", "roll_deg", "p_dps", "q_dps", "r_dps", "accel", "sound",
        "v_inertial", "aero_total_deg", "stag_enthalpy", "stag_pressure", "gimbal_deg"]
ND = len(DIAG)


@jit
def geodetic(x, y, z, a, e2):
    """Latitude, longitude (rad) and height above the ellipsoid (m) from ECEF."""
    lon = np.arctan2(y, x)
    rho = np.sqrt(x * x + y * y)
    if e2 == 0.0:
        r = np.sqrt(rho * rho + z * z)
        return np.arcsin(z / r), lon, r - a
    lat = np.arctan2(z, rho * (1 - e2))
    h = 0.0
    for _ in range(6):
        s = np.sin(lat)
        n = a / np.sqrt(1 - e2 * s * s)
        new = np.arctan2(z + e2 * n * s, rho)
        done = abs(new - lat) < 1e-13
        lat = new
        if done:
            break
    s, c = np.sin(lat), np.cos(lat)
    n = a / np.sqrt(1 - e2 * s * s)
    h = rho * c + z * s - n * (1 - e2 * s * s)
    return lat, lon, h


@jit
def _grid_index(z):
    """Segment index and fraction on atmosphere.GRID."""
    if z < 40_000.0:
        u = (z + 500.0) / 250.0
        base = 0
        n = 162
    elif z < 140_000.0:
        u = (z - 40_000.0) / 1000.0
        base = 162
        n = 100
    else:
        u = (z - 140_000.0) / 10_000.0
        base = 262
        n = 66
    if u < 0.0:
        u = 0.0
    i = int(u)
    if i > n - 1:
        i = n - 1
    f = u - i
    if f > 1.0:
        f = 1.0
    return base + i, f


@jit
def air(lat, lon, z, atm, cols):
    """Temperature, pressure, density, east and north wind. atm[col, node, (T, ln p, ln rho, u, v)]."""
    if z >= 800_000.0:
        return 999.99, 0.0, 0.0, 0.0, 0.0
    i, f = _grid_index(z)
    n = atm.shape[0]
    t = lp = lr = u = v = wsum = 0.0
    for c in range(n):
        w = 1.0
        if n > 1:
            dl = (lon - cols[c, 1] + np.pi) % (2 * np.pi) - np.pi
            dx = dl * np.cos(lat)
            dy = lat - cols[c, 0]
            w = 1.0 / (dx * dx + dy * dy + 1e-8)
        a, b = atm[c, i], atm[c, i + 1]
        t += w * (a[0] + f * (b[0] - a[0]))
        lp += w * (a[1] + f * (b[1] - a[1]))
        lr += w * (a[2] + f * (b[2] - a[2]))
        u += w * (a[3] + f * (b[3] - a[3]))
        v += w * (a[4] + f * (b[4] - a[4]))
        wsum += w
    return t / wsum, np.exp(lp / wsum), np.exp(lr / wsum), u / wsum, v / wsum


@jit
def stagnation(p, T, M):
    """Pitot pressure: isentropic below Mach 1, Rayleigh formula above (gamma = 1.4)."""
    g = GAMMA
    if M <= 1.0:
        return p * (1 + 0.5 * (g - 1) * M * M) ** (g / (g - 1))
    m2 = M * M
    return p * ((g + 1) ** 2 * m2 / (4 * g * m2 - 2 * (g - 1))) ** (g / (g - 1)) * (1 - g + 2 * g * m2) / (g + 1)


@jit
def friction(re, M):
    """Prandtl-Schlichting turbulent flat plate with a compressibility factor."""
    if re < 1e3:
        re = 1e3
    return 0.455 / np.log10(re) ** 2.58 / (1 + 0.144 * M * M) ** 0.65


@jit
def table_row(t, tt, hint, out, slope):
    n = tt.shape[0]
    i = hint
    if i > n - 2:
        i = n - 2
    while i > 0 and t < tt[i, 0]:
        i -= 1
    while i < n - 2 and t >= tt[i + 1, 0]:
        i += 1
    dt = tt[i + 1, 0] - tt[i, 0]
    f = (t - tt[i, 0]) / dt if dt > 0 else 0.0
    if f < 0.0:
        f = 0.0
    inside = f <= 1.0
    if f > 1.0:
        f = 1.0
    for k in range(tt.shape[1]):
        d = tt[i + 1, k] - tt[i, k]
        out[k] = tt[i, k] + f * d
        slope[k] = d / dt if (inside and dt > 0) else 0.0
    return i


@jit
def aero_lookup(machs, grid, M, alpha, w_super):
    """CA, CN, Cm, Cmq from grid[regime, mach, alpha, coef]; alpha nodes are uniform over 0..pi."""
    nm, na = grid.shape[1], grid.shape[2]
    i = 0
    while i < nm - 2 and M >= machs[i + 1]:
        i += 1
    f = (M - machs[i]) / (machs[i + 1] - machs[i]) if nm > 1 else 0.0
    f = min(max(f, 0.0), 1.0)
    i1 = i + 1 if nm > 1 else i
    u = alpha / np.pi * (na - 1)
    j = min(int(u), na - 2) if na > 1 else 0
    g = u - j if na > 1 else 0.0
    j1 = j + 1 if na > 1 else j
    r0 = r1 = r2 = r3 = 0.0
    for s in range(2):
        ws = w_super if s == 1 else 1 - w_super
        if ws <= 0.0:
            continue
        for ii, wf in ((i, 1 - f), (i1, f)):
            for jj, wg in ((j, 1 - g), (j1, g)):
                w = ws * wf * wg
                c = grid[s, ii, jj]
                r0 += w * c[0]
                r1 += w * c[1]
                r2 += w * c[2]
                r3 += w * c[3]
    return r0, r1, r2, r3


@jit
def rotation(q):
    """Body to ECI rotation matrix from a scalar-first quaternion (normalised here)."""
    w, x, y, z = q[0], q[1], q[2], q[3]
    n = 1.0 / np.sqrt(w * w + x * x + y * y + z * z)
    w, x, y, z = w * n, x * n, y * n, z * n
    R = np.empty((3, 3))
    R[0, 0] = 1 - 2 * (y * y + z * z)
    R[0, 1] = 2 * (x * y - w * z)
    R[0, 2] = 2 * (x * z + w * y)
    R[1, 0] = 2 * (x * y + w * z)
    R[1, 1] = 1 - 2 * (x * x + z * z)
    R[1, 2] = 2 * (y * z - w * x)
    R[2, 0] = 2 * (x * z - w * y)
    R[2, 1] = 2 * (y * z + w * x)
    R[2, 2] = 1 - 2 * (x * x + y * y)
    return R


@jit
def gravity(x, y, z, gm, j2, a):
    r2 = x * x + y * y + z * z
    r = np.sqrt(r2)
    k = -gm / (r2 * r)
    if j2 == 0.0:
        return k * x, k * y, k * z
    c = 1.5 * j2 * a * a / r2
    s = 5 * z * z / r2
    return k * x * (1 + c * (1 - s)), k * y * (1 + c * (1 - s)), k * z * (1 + c * (3 - s))


@jit
def rhs(t, y, dy, tt, hint, atm, cols, machs, grid, P, I, row, slope, d):
    """Time derivative. When d has ND entries, diagnostics are written to it as well."""
    diag = d.shape[0] == ND
    hint = table_row(t, tt, hint, row, slope)
    m = row[MASS]
    x, yy, z = y[0], y[1], y[2]
    vx, vy, vz = y[3], y[4], y[5]
    th = P[P_OMEGA] * t
    c, s = np.cos(th), np.sin(th)
    ex, ey = c * x + s * yy, -s * x + c * yy
    lat, lon, h = geodetic(ex, ey, z, P[P_A], P[P_E2])
    T, p, rho, u, v = air(lat, lon, h, atm, cols)
    # Local east, north, up directions in ECI
    sl, cl = np.sin(lat), np.cos(lat)
    so, co = np.sin(lon + th), np.cos(lon + th)
    E0, E1 = -so, co
    N0, N1, N2 = -sl * co, -sl * so, cl
    U0, U1, U2 = cl * co, cl * so, sl
    # Velocity relative to the rotating Earth, then to the moving air
    gx = vx + P[P_OMEGA] * yy
    gy = vy - P[P_OMEGA] * x
    gz = vz
    ax = gx - (u * E0 + v * N0)
    ay = gy - (u * E1 + v * N1)
    az = gz - v * N2
    V = np.sqrt(ax * ax + ay * ay + az * az)
    sound = np.sqrt(GAMMA * R_AIR * T)
    M = V / sound
    qbar = 0.5 * rho * V * V
    mu = SUTHERLAND_BETA * T ** 1.5 / (T + SUTHERLAND_S)
    Gx, Gy, Gz = gravity(x, yy, z, P[P_GM], P[P_J2], P[P_A])
    rot = I[I_ROT] == 1
    fx = fy = fz = 0.0               # non-gravitational force, ECI
    S, L = P[P_S], P[P_L]
    dreg = P[P_DIAM]
    alpha = 0.0
    beta = 0.0
    atot = 0.0
    drag = lift = mom = gim = 0.0
    bx = by = bz = 0.0
    thrust = 0.0
    F0 = row[FX] - p * row[AX]
    F1 = row[FY] - p * row[AY]
    F2 = row[FZ] - p * row[AZ]
    burning = row[MDOT] > 0.0
    if burning:
        thrust = np.sqrt(F0 * F0 + F1 * F1 + F2 * F2)
    else:
        F0 = F1 = F2 = 0.0

    # Commanded nose direction while steering
    c0 = c1 = c2 = 0.0
    if I[I_CTRL] > 0:
        # Launch direction and pitch-over axis are fixed to the rotating Earth
        d0 = c * P[P_DX] - s * P[P_DY]
        d1 = s * P[P_DX] + c * P[P_DY]
        d2 = P[P_DZ]
        e0 = c * P[P_EX] - s * P[P_EY]
        e1 = s * P[P_EX] + c * P[P_EY]
        e2_ = P[P_EZ]
        ang = 0.0
        if t > P[P_TKICK]:
            ang = P[P_KICK] * min((t - P[P_TKICK]) / max(P[P_DTKICK], 1e-6), 1.0)
        if I[I_CTRL] == 3:
            ang = row[TURN]
        sg = np.sqrt(gx * gx + gy * gy + gz * gz)
        if I[I_CTRL] == 2 and t > P[P_TKICK] + 2.0 * P[P_DTKICK] and sg > 1.0:
            c0, c1, c2 = gx / sg, gy / sg, gz / sg
        else:
            ca, sa = np.cos(ang), np.sin(ang)
            c0, c1, c2 = ca * d0 + sa * e0, ca * d1 + sa * e1, ca * d2 + sa * e2_

    if rot:
        R = rotation(y[6:10])
        bx = R[0, 0] * ax + R[1, 0] * ay + R[2, 0] * az
        by = R[0, 1] * ax + R[1, 1] * ay + R[2, 1] * az
        bz = R[0, 2] * ax + R[1, 2] * ay + R[2, 2] * az
        # Body rate relative to the rotating Earth, for aerodynamic damping
        w0 = y[10] - P[P_OMEGA] * R[2, 0]
        w1 = y[11] - P[P_OMEGA] * R[2, 1]
        w2 = y[12] - P[P_OMEGA] * R[2, 2]
        lat_v = np.sqrt(by * by + bz * bz)
        atot = np.arctan2(lat_v, bx)
        A0 = A1 = A2 = 0.0
        M0_ = M1 = M2 = 0.0
        if I[I_AERO] == 1 and rho > 0.0 and V > 1e-6:
            ren = rho * lat_v * dreg / mu
            w_sup = 0.0
            if ren > 1e5:
                w_sup = min((np.log10(ren) - 5.0) / 1.3, 1.0)
            CA, CN, Cm, Cmq = aero_lookup(machs, grid, M, atot, w_sup)
            if P[P_SWET] > 0.0:
                cosa = bx / V
                CA += friction(rho * V * P[P_LEN] / mu, M) * P[P_SWET] / S * cosa * abs(cosa)
            CA *= P[P_KD]
            CN *= P[P_KD] * P[P_KN]
            Cm *= P[P_KD] * P[P_KN]
            A0 = -CA * qbar * S
            if lat_v > 1e-9:
                A1 = -CN * qbar * S * by / lat_v
                A2 = -CN * qbar * S * bz / lat_v
                M1 = Cm * qbar * S * L * bz / lat_v
                M2 = -Cm * qbar * S * L * by / lat_v
            k = 0.25 * rho * V * S * L * L
            M0_ += P[P_CLP] * k * w0
            M1 += Cmq * k * w1
            M2 += Cmq * P[P_YAWDAMP] * k * w2
            # Move the moment from the aerodynamic reference point to the centre of mass
            rx, ry, rz = P[P_XREF] - row[CGX], -row[CGY], -row[CGZ]
            M0_ += ry * A2 - rz * A1
            M1 += rz * A0 - rx * A2
            M2 += rx * A1 - ry * A0
            if diag:
                drag = -(A0 * bx + A1 * by + A2 * bz) / V
                tot2 = A0 * A0 + A1 * A1 + A2 * A2 - drag * drag
                lift = np.sqrt(max(tot2, 0.0))
        mom = np.sqrt(M0_ * M0_ + M1 * M1 + M2 * M2)
        # Parachute: drag along the relative wind at the attachment point
        if P[P_CDA] > 0.0 and t >= P[P_TOPEN] and V > 1e-6:
            fill = min((t - P[P_TOPEN]) / max(P[P_TFILL], 1e-3), 1.0)
            D = qbar * P[P_CDA] * fill
            C0, C1, C2 = -D * bx / V, -D * by / V, -D * bz / V
            rx, ry, rz = P[P_XCHUTE] - row[CGX], -row[CGY], -row[CGZ]
            A0 += C0
            A1 += C1
            A2 += C2
            M0_ += ry * C2 - rz * C1
            M1 += rz * C0 - rx * C2
            M2 += rx * C1 - ry * C0
            drag += D
        # Thrust moment about the centre of mass, from r x F tabulated about the body origin
        if burning:
            M0_ += row[MX] - p * row[NX] - (row[CGY] * F2 - row[CGZ] * F1)
            M1 += row[MY] - p * row[NY_] - (row[CGZ] * F0 - row[CGX] * F2)
            M2 += row[MZ] - p * row[NZ] - (row[CGX] * F1 - row[CGY] * F0)
        if I[I_CTRL] > 0:
            k0 = R[0, 0] * c0 + R[1, 0] * c1 + R[2, 0] * c2
            k1 = R[0, 1] * c0 + R[1, 1] * c1 + R[2, 1] * c2
            k2 = R[0, 2] * c0 + R[1, 2] * c1 + R[2, 2] * c2
            # Rotation from the nose (1,0,0) towards the command: cross product (0, -k2, k1)
            wn, ze = P[P_WN], P[P_ZETA]
            req1 = row[IYY] * (wn * wn * -k2 - 2 * ze * wn * w1) - M1
            req2 = row[IZZ] * (wn * wn * k1 - 2 * ze * wn * w2) - M2
            lever = row[CGX] - P[P_XGIMBAL]
            if burning and P[P_GIMBAL] > 0.0 and lever > 0.0:
                Fz_, Fy_ = req1 / lever, -req2 / lever
                want = np.sqrt(Fz_ * Fz_ + Fy_ * Fy_)
                cap = thrust * np.sin(P[P_GIMBAL])
                k = min(1.0, cap / want) if want > 0 else 0.0
                Fz_ *= k
                Fy_ *= k
                side = min(want, cap)
                F0 -= thrust - np.sqrt(max(thrust * thrust - side * side, 0.0))
                F1 += Fy_
                F2 += Fz_
                M1 += lever * Fz_
                M2 -= lever * Fy_
                gim = np.degrees(np.arcsin(min(side / max(thrust, 1e-9), 1.0)))
                req1 -= lever * Fz_
                req2 += lever * Fy_
            if P[P_RCS] > 0.0:
                cap = P[P_RCS]
                M1 += min(max(req1, -cap), cap)
                M2 += min(max(req2, -cap), cap)
            if burning or P[P_RCS] > 0.0:
                M0_ -= 2 * ze * wn * row[IXX] * w0      # roll rate is held to zero
        B0, B1, B2 = A0 + F0, A1 + F1, A2 + F2
        fx = R[0, 0] * B0 + R[0, 1] * B1 + R[0, 2] * B2
        fy = R[1, 0] * B0 + R[1, 1] * B1 + R[1, 2] * B2
        fz = R[2, 0] * B0 + R[2, 1] * B1 + R[2, 2] * B2
        # Rigid-body rotation
        a11, a22, a33 = row[IXX], row[IYY], row[IZZ]
        a12, a13, a23 = -row[IXY], -row[IXZ], -row[IYZ]
        o0, o1, o2 = y[10], y[11], y[12]
        H0 = a11 * o0 + a12 * o1 + a13 * o2
        H1 = a12 * o0 + a22 * o1 + a23 * o2
        H2 = a13 * o0 + a23 * o1 + a33 * o2
        T0_ = M0_ - (o1 * H2 - o2 * H1)
        T1_ = M1 - (o2 * H0 - o0 * H2)
        T2_ = M2 - (o0 * H1 - o1 * H0)
        if I[I_VARMASS] == 1 and burning:
            ki = P[P_KIDOT]
            T0_ -= ki * (slope[IXX] * o0 - slope[IXY] * o1 - slope[IXZ] * o2)
            T1_ -= ki * (-slope[IXY] * o0 + slope[IYY] * o1 - slope[IYZ] * o2)
            T2_ -= ki * (-slope[IXZ] * o0 - slope[IYZ] * o1 + slope[IZZ] * o2)
            le = row[XE] - row[CGX]
            T1_ -= P[P_KJET] * row[MDOT] * le * le * o1
            T2_ -= P[P_KJET] * row[MDOT] * le * le * o2
        det = (a11 * (a22 * a33 - a23 * a23) - a12 * (a12 * a33 - a23 * a13)
               + a13 * (a12 * a23 - a22 * a13))
        dy[10] = ((a22 * a33 - a23 * a23) * T0_ + (a13 * a23 - a12 * a33) * T1_ + (a12 * a23 - a13 * a22) * T2_) / det
        dy[11] = ((a13 * a23 - a12 * a33) * T0_ + (a11 * a33 - a13 * a13) * T1_ + (a12 * a13 - a11 * a23) * T2_) / det
        dy[12] = ((a12 * a23 - a13 * a22) * T0_ + (a12 * a13 - a11 * a23) * T1_ + (a11 * a22 - a12 * a12) * T2_) / det
        qw, qx, qy, qz = y[6], y[7], y[8], y[9]
        corr = 0.5 * (1 - (qw * qw + qx * qx + qy * qy + qz * qz))      # pulls |q| back to 1
        dy[6] = 0.5 * (-qx * o0 - qy * o1 - qz * o2) + corr * qw
        dy[7] = 0.5 * (qw * o0 + qy * o2 - qz * o1) + corr * qx
        dy[8] = 0.5 * (qw * o1 + qz * o0 - qx * o2) + corr * qy
        dy[9] = 0.5 * (qw * o2 + qx * o1 - qy * o0) + corr * qz
        axial, side_ = A0 + F0, np.sqrt((A1 + F1) ** 2 + (A2 + F2) ** 2)
        if V > 1e-6:
            alpha = np.arctan2(bz, bx)
            beta = np.arcsin(min(max(by / V, -1.0), 1.0))
    else:
        for k in range(6, 13):
            dy[k] = 0.0
        if I[I_AERO] == 1 and rho > 0.0 and V > 1e-6:
            re = rho * V * dreg / mu
            w_sup = min(max((np.log10(max(re, 1.0)) - 5.0) / 1.3, 0.0), 1.0)
            CD, _, _, _ = aero_lookup(machs, grid, M, 0.0, w_sup)
            drag = CD * P[P_KD] * qbar * S
        if P[P_CDA] > 0.0 and t >= P[P_TOPEN]:
            drag += qbar * P[P_CDA] * min((t - P[P_TOPEN]) / max(P[P_TFILL], 1e-3), 1.0)
        if V > 1e-6:
            fx, fy, fz = -drag * ax / V, -drag * ay / V, -drag * az / V
        if burning:
            if I[I_CTRL] == 0:
                sg = max(np.sqrt(gx * gx + gy * gy + gz * gz), 1e-9)
                c0, c1, c2 = gx / sg, gy / sg, gz / sg
            fx += thrust * c0
            fy += thrust * c1
            fz += thrust * c2
        axial, side_ = np.sqrt(fx * fx + fy * fy + fz * fz), 0.0
    dy[0], dy[1], dy[2] = vx, vy, vz
    dy[3], dy[4], dy[5] = Gx + fx / m, Gy + fy / m, Gz + fz / m

    hs = 1004.685 * T + 0.5 * V * V
    ps = stagnation(p, T, M)
    flux = 0.0
    dy[13] = dy[14] = 0.0
    if I[I_HEAT] == 1:
        flux = P[P_KSG] * np.sqrt(ps / P[P_RN]) * (hs - 1004.685 * y[13])
        dy[14] = max(flux, 0.0)
        if I[I_COOL] == 1:
            dy[13] = (flux - P[P_EMIS] * STEFAN_BOLTZMANN * (y[13] ** 4 - P[P_TENV] ** 4)) / P[P_RCT]
    if diag:
        vn = gx * N0 + gy * N1 + gz * N2
        ve = gx * E0 + gy * E1
        vu = gx * U0 + gy * U1 + gz * U2
        d[0], d[1], d[2] = np.degrees(lat), np.degrees(lon), h
        d[3], d[4], d[5] = vn, ve, -vu
        d[6], d[7], d[8], d[9] = np.sqrt(vn * vn + ve * ve + vu * vu), V, M, qbar
        d[10], d[11] = np.degrees(alpha), np.degrees(beta)
        d[12] = rho * V * P[P_LEN] / mu
        n = AVOGADRO * p / (R_AIR * M0 * T)
        d[13] = 1 / (np.sqrt(2) * np.pi * COLLISION_DIAMETER ** 2 * n) / P[P_LEN] if n > 0 else np.inf
        d[14], d[15], d[16], d[17], d[18] = T, p, rho, u, v
        d[19], d[20] = m, thrust
        d[21], d[22] = axial / m / 9.80665, side_ / m / 9.80665
        d[23], d[24], d[25], d[26], d[27], d[28] = drag, lift, mom, flux, y[13], y[14]
        if rot:
            # Euler 3-2-1 angles of the body relative to local north-east-down
            n0 = R[0, 0] * N0 + R[1, 0] * N1 + R[2, 0] * N2
            e0 = R[0, 0] * E0 + R[1, 0] * E1
            u0 = R[0, 0] * U0 + R[1, 0] * U1 + R[2, 0] * U2
            u1 = R[0, 1] * U0 + R[1, 1] * U1 + R[2, 1] * U2
            u2 = R[0, 2] * U0 + R[1, 2] * U1 + R[2, 2] * U2
            d[29] = np.degrees(np.arctan2(e0, n0))
            d[30] = np.degrees(np.arcsin(min(max(u0, -1.0), 1.0)))
            d[31] = np.degrees(np.arctan2(-u1, -u2))
            d[32], d[33], d[34] = np.degrees(y[10]), np.degrees(y[11]), np.degrees(y[12])
        else:
            for k in range(29, 35):
                d[k] = np.nan
            d[10] = d[11] = np.nan
        d[35] = np.sqrt(dy[3] ** 2 + dy[4] ** 2 + dy[5] ** 2)
        d[36] = sound
        d[37] = np.sqrt(vx * vx + vy * vy + vz * vz)
        d[38] = np.degrees(atot) if rot else np.nan
        d[39], d[40] = hs, ps
        d[41] = gim
    return hint


@jit
def height(t, y, P):
    th = P[P_OMEGA] * t
    c, s = np.cos(th), np.sin(th)
    return geodetic(c * y[0] + s * y[1], -s * y[0] + c * y[1], y[2], P[P_A], P[P_E2])[2]


_C = np.array([0, 1 / 5, 3 / 10, 4 / 5, 8 / 9, 1.0, 1.0])
_A = np.array([
    [0, 0, 0, 0, 0, 0], [1 / 5, 0, 0, 0, 0, 0], [3 / 40, 9 / 40, 0, 0, 0, 0],
    [44 / 45, -56 / 15, 32 / 9, 0, 0, 0], [19372 / 6561, -25360 / 2187, 64448 / 6561, -212 / 729, 0, 0],
    [9017 / 3168, -355 / 33, 46732 / 5247, 49 / 176, -5103 / 18656, 0],
    [35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84]])
_E = np.array([-71 / 57600, 0, 71 / 16695, -71 / 1920, 17253 / 339200, -22 / 525, 1 / 40])
_PM = np.array([     # Shampine's fourth-order interpolant for the Dormand-Prince pair
    [1, -8048581381 / 2820520608, 8663915743 / 2820520608, -12715105075 / 11282082432], [0, 0, 0, 0],
    [0, 131558114200 / 32700410799, -68118460800 / 10900136933, 87487479700 / 32700410799],
    [0, -1754552775 / 470086768, 14199869525 / 1410260304, -10690763975 / 1880347072],
    [0, 127303824393 / 49829197408, -318862633887 / 49829197408, 701980252875 / 199316789632],
    [0, -282668133 / 205662961, 2019193451 / 616988883, -1453857185 / 822651844],
    [0, 40617522 / 29380423, -110615467 / 29380423, 69997945 / 29380423]])


@jit
def _dense(y0, K, h, th, out):
    p1, p2, p3, p4 = th, th * th, th ** 3, th ** 4
    for k in range(NY):
        a = 0.0
        for s in range(7):
            a += K[s, k] * (_PM[s, 0] * p1 + _PM[s, 1] * p2 + _PM[s, 2] * p3 + _PM[s, 3] * p4)
        out[k] = y0[k] + h * a


# Why a flight segment ended
END_TIME, END_GROUND, END_ALTITUDE, END_LIMIT, END_STEPS, END_BAD = 0, 1, 2, 3, 4, 5


@jit
def _limit_values(d, out):
    out[L_Q] = d[9]
    out[L_AX] = abs(d[21])
    out[L_LAT] = d[22]
    out[L_QA] = d[9] * np.radians(d[38]) if d[38] == d[38] else 0.0
    out[L_TEMP] = d[27]
    out[L_MOM] = d[25]


@jit
def fly(t0, t1, y0, stops, tt, atm, cols, machs, grid, P, I, limits, alt_stops, rtol, record, hmax):
    """Integrate from t0 to t1 or to the first event.

    stops: sorted times the integrator must land on (table breakpoints).
    alt_stops: rows of (height, direction); stop when the height is crossed going up (+1) or down (-1).
    Returns end code, index of the limit or altitude stop, step times and states, and step counts.
    """
    cap = 60000 if record else 1
    ts = np.empty(4096 if record else 1)
    ys = np.empty((4096 if record else 1, NY))
    y = y0.copy()
    t = t0
    n = 0
    if record:
        ts[0] = t
        ys[0] = y
        n = 1
    atol = np.array([1e-2, 1e-2, 1e-2, 1e-4, 1e-4, 1e-4, 1e-7, 1e-7, 1e-7, 1e-7, 1e-7, 1e-7, 1e-7, 1e-2, 10.0])
    atol *= rtol / 1e-7
    K = np.zeros((7, NY))
    tmp = np.empty(NY)
    ynew = np.empty(NY)
    row = np.empty(NT)
    slope = np.empty(NT)
    nod = np.empty(0)
    dg = np.empty(ND)
    lv = np.zeros(NL)
    watch = False
    for k in range(NL):
        if limits[k] < np.inf:
            watch = True
    hint = rhs(t, y, K[0], tt, 0, atm, cols, machs, grid, P, I, row, slope, nod)
    h = min(0.01, t1 - t0) if t1 > t0 else 0.0
    h0 = height(t, y, P)
    si = 0
    accepted = rejected = 0
    code = END_TIME
    which = -1
    while t < t1 - 1e-9:
        while si < stops.shape[0] and stops[si] <= t + 1e-9:
            si += 1
        target = t1
        if si < stops.shape[0] and stops[si] < target:
            target = stops[si]
        h = min(h, hmax)
        land = False
        if t + h * 1.0001 >= target:
            h_try = target - t
            land = True
        else:
            h_try = h
        for s in range(1, 7):
            for k in range(NY):
                a = 0.0
                for j in range(s):
                    a += _A[s, j] * K[j, k]
                tmp[k] = y[k] + h_try * a
            if s == 6:
                ynew[:] = tmp
            # Stay on this side of a table breakpoint so its slopes are the ones used
            te = t + _C[s] * h_try
            if land and te > target - 1e-9:
                te = target - 1e-9
            hint = rhs(te, tmp, K[s], tt, hint, atm, cols, machs, grid, P, I, row, slope, nod)
        err = 0.0
        bad = False
        for k in range(NY):
            e = 0.0
            for s in range(7):
                e += _E[s] * K[s, k]
            sc = atol[k] + rtol * (max(abs(y[k]), abs(ynew[k])) if k >= 3 else 0.0)
            e = h_try * e / sc
            err += e * e
            if not np.isfinite(ynew[k]):
                bad = True
        err = np.sqrt(err / NY)
        if bad or not np.isfinite(err):
            if h_try < 1e-9:
                code = END_BAD
                break
            h = h_try * 0.1
            rejected += 1
            hint = rhs(t, y, K[0], tt, hint, atm, cols, machs, grid, P, I, row, slope, nod)
            continue
        if err > 1.0:
            h = h_try * max(0.2, 0.9 * err ** -0.2)
            rejected += 1
            if h < 1e-10:
                code = END_BAD
                break
            continue
        accepted += 1
        tn = target if land else t + h_try
        h1 = height(tn, ynew, P)
        # Events inside this step, earliest first, found by bisection on the dense interpolant
        hit = 2.0
        for kind in range(3):
            lim = -1
            if kind == 0:
                crossed = h0 > P[P_GROUND] and h1 <= P[P_GROUND]
            elif kind == 1:
                crossed = False
                for k in range(alt_stops.shape[0]):
                    a_, s_ = alt_stops[k, 0], alt_stops[k, 1]
                    if (s_ > 0 and h0 < a_ <= h1 and (lim < 0 or a_ < alt_stops[lim, 0])) or (
                            s_ < 0 and h0 > a_ >= h1 and (lim < 0 or a_ > alt_stops[lim, 0])):
                        crossed = True
                        lim = k
            else:
                crossed = False
                if watch:
                    rhs(tn - 1e-9, ynew, tmp, tt, hint, atm, cols, machs, grid, P, I, row, slope, dg)
                    _limit_values(dg, lv)
                    for k in range(NL):
                        if lv[k] > limits[k]:
                            crossed = True
                            lim = k
            if not crossed:
                continue
            lo, hi = 0.0, 1.0
            for _ in range(45):
                mid = 0.5 * (lo + hi)
                _dense(y, K, h_try, mid, tmp)
                tm = t + mid * h_try
                if kind == 0:
                    past = height(tm, tmp, P) <= P[P_GROUND]
                elif kind == 1:
                    hm = height(tm, tmp, P)
                    past = hm >= alt_stops[lim, 0] if alt_stops[lim, 1] > 0 else hm <= alt_stops[lim, 0]
                else:
                    dtmp = np.empty(NY)
                    rhs(tm, tmp, dtmp, tt, hint, atm, cols, machs, grid, P, I, row, slope, dg)
                    _limit_values(dg, lv)
                    past = lv[lim] > limits[lim]
                if past:
                    hi = mid
                else:
                    lo = mid
            if hi < hit:
                hit = hi
                code = END_GROUND if kind == 0 else (END_ALTITUDE if kind == 1 else END_LIMIT)
                which = lim
        if hit <= 1.0:
            _dense(y, K, h_try, hit, tmp)
            t = t + hit * h_try
            y[:] = tmp
        else:
            t = tn
            y[:] = ynew
        qn = np.sqrt(y[6] ** 2 + y[7] ** 2 + y[8] ** 2 + y[9] ** 2)
        if qn > 0:
            for k in range(6, 10):
                y[k] /= qn
        h0 = h1
        if record:
            if n == ts.shape[0]:
                ts = np.concatenate((ts, np.empty(n)))
                ys = np.concatenate((ys, np.empty((n, NY))))
            ts[n] = t
            ys[n] = y
            n += 1
        if hit <= 1.0:
            break
        if accepted >= 400000 or n >= cap and record:
            code = END_STEPS
            break
        if not land or h_try >= h:
            h = h_try * min(5.0, 0.9 * max(err, 1e-10) ** -0.2)
        if land:
            hint = rhs(t, y, K[0], tt, hint, atm, cols, machs, grid, P, I, row, slope, nod)
        else:
            K[0] = K[6]
    if not record:
        ts[0] = t
        ys[0] = y
        n = 1
    return code, which, ts[:n], ys[:n], accepted, rejected


@jit
def diagnose(ts, ys, tt, atm, cols, machs, grid, P, I):
    n = ts.shape[0]
    out = np.empty((n, ND))
    dy = np.empty(NY)
    row = np.empty(NT)
    slope = np.empty(NT)
    hint = 0
    for k in range(n):
        hint = rhs(ts[k], ys[k], dy, tt, hint, atm, cols, machs, grid, P, I, row, slope, out[k])
    return out
