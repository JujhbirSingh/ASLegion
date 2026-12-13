"""Physical constants. Every value names the reference it was read from (ids match sources.py)."""

# WGS 84 defining values and J2, as tabulated in NASA/TM-2015-218675 vol. II ("nesc").
WGS84_A = 6378137.0                 # m
WGS84_F = 1 / 298.257223563
WGS84_E2 = WGS84_F * (2 - WGS84_F)
GM_EARTH = 3.986004418e14           # m3/s2
OMEGA_EARTH = 7.292115e-5           # rad/s
J2 = 0.00108262982                  # un-normalised second zonal harmonic
SPHERE_R = 6371007.1809             # m, only used by the spherical-Earth check cases

# U.S. Standard Atmosphere 1976, tables 2 and 4 ("ussa76").
G0 = 9.80665                        # m/s2
R_STAR = 8314.32                    # N m/(kmol K)
M0 = 28.9644                        # kg/kmol, sea-level mean molecular weight
R_AIR = R_STAR / M0                 # J/(kg K)
R_EARTH_USSA = 6356766.0            # m, radius used for geopotential altitude
GAMMA = 1.40
SUTHERLAND_BETA = 1.458e-6          # kg/(s m K^0.5)
SUTHERLAND_S = 110.4                # K (the report prints 110 in table 2 and corrects it to 110.4)
COLLISION_DIAMETER = 3.65e-10       # m
AVOGADRO = 6.022169e26              # 1/kmol
P0 = 101325.0                       # Pa

# Convective stagnation heating for air, NASA TR R-376 table II ("sutton_graves"):
# K = 0.1113 kg/(s m^1.5 atm^0.5), converted here to pascals.
SUTTON_GRAVES_K_AIR = 0.1113 / 101325.0 ** 0.5
STEFAN_BOLTZMANN = 5.670374419e-8   # W/(m2 K4), exact SI (CODATA 2018)
