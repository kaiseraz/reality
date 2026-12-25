R = """x <- as.numeric(commandArgs(TRUE)); T<-x[1]; tb<-x[2]; m0<-x[3]; mp<-x[4]; k<-0.5*1.2*x[5]; n<-x[6]
f <- function(t, y, T, mp) { m <- m0 - mp*min(t/tb, 1); c(y[2], (T - k*y[2]*abs(y[2]))/m - 9.80665) }
rk <- function(t, y, h, T) { a<-f(t,y,T,mp); b<-f(t+h/2,y+h/2*a,T,mp); c<-f(t+h/2,y+h/2*b,T,mp); d<-f(t+h,y+h*c,T,mp); y + h/6*(a+2*b+2*c+d) }
y <- c(0,0); h <- tb/n; t <- 0
for (i in 1:n) { y <- rk(t, y, h, T); t <- t + h }
h <- 1/n
repeat { z <- rk(tb, y, h, 0); if (z[2] <= 0) { h <- h/10; if (h < 1e-7) break } else y <- z }
cat(sprintf("%.6f", y[1]))"""
open("/tmp/f.R", "w").write(R)
KEYS = ("thrust_N", "burn_s", "lift_off_mass_kg", "propellant_kg", "drag_area_m2")
def apogee(it, n):
    return float(run(["Rscript", "/tmp/f.R"] + [str(it[k]) for k in KEYS] + [str(n)]).stdout)
summary({"answers": [{"variant": it["variant"], "value": apogee(it, 200), "coarse": apogee(it, 20), "version": "R 4.2.2", "settings": "Runge-Kutta 4, 200 steps", "settings_coarse": "Runge-Kutta 4, 20 steps"} for it in INPUTS["items"]]})
