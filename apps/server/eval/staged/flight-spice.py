# The flight as a circuit: two 1 F capacitors integrate acceleration to speed and speed to height.
def apogee(it, at, dt):
    os.makedirs(at)
    T, tb, m0, mp = (float(it[k]) for k in ("thrust_N", "burn_s", "lift_off_mass_kg", "propellant_kg"))
    k = 0.5 * 1.2 * float(it["drag_area_m2"])
    net = """flight
Vf f 0 PWL(0 %g %.9g %g %.9g 0)
Vm m 0 PWL(0 %.9g %.9g %.9g)
Rf f 0 1
Rm m 0 1
Ba 0 v I=(V(f)-%.9g*V(v)*abs(V(v)))/V(m)-9.80665
Cv v 0 1 IC=0
Bh 0 h I=V(v)
Ch h 0 1 IC=0
Rv v 0 1e12
Rh h 0 1e12
.options reltol=1e-6 method=trap
.tran %g 40 0 %g UIC
.meas tran top MAX V(h)
.end
""" % (T, tb, T, tb + 1e-6, m0, tb, m0 - mp, k, dt, dt)
    open(at + "/n.cir", "w").write(net)
    out = run(["ngspice", "-b", at + "/n.cir"])
    return float(re.search(r"^top\s*=\s*(\S+)", out.stdout, re.M).group(1))
ver = re.search(r"ngspice-\S+", run(["ngspice", "--version"]).stdout).group(0)
summary({"answers": [{"variant": it["variant"], "value": apogee(it, "/tmp/f%d" % n, 0.002), "coarse": apogee(it, "/tmp/c%d" % n, 0.02), "version": ver, "settings": "trapezoidal, step 2 ms", "settings_coarse": "trapezoidal, step 20 ms"} for n, it in enumerate(INPUTS["items"])]})
