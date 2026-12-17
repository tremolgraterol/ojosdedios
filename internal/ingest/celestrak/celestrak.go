// Package celestrak descarga TLEs de CelesTrak y propaga posiciones con
// SGP4 (joshuaferrara/go-satellite). A diferencia del feed AIS/ADS-B, los
// satélites no reportan posición: la calculamos localmente desde su
// efeméride, así el poll al origen es cada horas pero la posición se
// actualiza cada pocos segundos.
package celestrak

import (
	"context"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"strings"
	"time"

	satellite "github.com/joshuaferrara/go-satellite"

	"ojo/internal/ingest"
	"ojo/internal/model"
)

// tleSat guarda la efeméride parseada + metadatos del catálogo.
type tleSat struct {
	sat   satellite.Satellite
	norad string
	name  string
}

// Poller re-descarga TLEs cada refresh y propaga cada interval.
type Poller struct {
	groups   []string
	interval time.Duration // cadencia de propagación (posición live)
	refresh  time.Duration // cadencia de re-descarga de TLEs
	hc       *http.Client
}

func New(groups []string, interval, refresh time.Duration) *Poller {
	if interval <= 0 {
		interval = 8 * time.Second
	}
	if refresh <= 0 {
		refresh = 2 * time.Hour
	}
	if len(groups) == 0 {
		groups = []string{"stations", "visual"}
	}
	return &Poller{groups: groups, interval: interval, refresh: refresh,
		hc: &http.Client{Timeout: 30 * time.Second}}
}

func (p *Poller) Name() string { return "celestrak" }

func (p *Poller) Run(ctx context.Context, sink ingest.Sink) error {
	log.Printf("[celestrak] grupos %v · propaga cada %s · TLE cada %s",
		p.groups, p.interval, p.refresh)
	var sats []tleSat
	var lastTLE time.Time
	for {
		if time.Since(lastTLE) > p.refresh || sats == nil {
			if got, err := p.fetchTLEs(ctx); err != nil {
				log.Printf("[celestrak] TLE: %v", err)
				if sats == nil { // sin efemérides aún: reintenta en 60s
					select {
					case <-ctx.Done():
						return nil
					case <-time.After(60 * time.Second):
						continue
					}
				}
			} else {
				sats = got
				lastTLE = time.Now()
				log.Printf("[celestrak] %d TLEs cargados", len(sats))
			}
		}
		if len(sats) > 0 {
			propagate(ctx, sink, sats)
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(p.interval):
		}
	}
}

// fetchTLEs baja el catálogo TLE de cada grupo. Un grupo caído no aborta
// el resto: se loguea y se sigue con lo que haya (CelesTrak a veces 429/503).
// Fallback: si TODOS los grupos fallan (CelesTrak bloqueado/caído desde la
// red local), se usa el boletín diario de AMSAT — mismo formato 3-líneas.
func (p *Poller) fetchTLEs(ctx context.Context) ([]tleSat, error) {
	var out []tleSat
	var errs []string
	for _, g := range p.groups {
		body, err := p.get(ctx, fmt.Sprintf(
			"https://celestrak.org/NORAD/elements/gp.php?GROUP=%s&FORMAT=tle", g))
		if err != nil {
			errs = append(errs, g+": "+err.Error())
			continue
		}
		out = append(out, parseTLE(string(body))...)
	}
	if len(out) == 0 {
		// mirror AMSAT: un solo archivo, cubre stations + visual (~600 sats)
		if body, err := p.get(ctx, "https://www.amsat.org/tle/daily-bulletin.txt"); err == nil {
			out = parseTLE(string(body))
			if len(out) > 0 {
				log.Printf("[celestrak] CelesTrak inalcanzable — usando mirror AMSAT (%d TLEs)", len(out))
				return out, nil
			}
		}
		if len(errs) > 0 {
			return nil, fmt.Errorf("%s", strings.Join(errs, "; "))
		}
	}
	for _, e := range errs {
		log.Printf("[celestrak] grupo %s", e)
	}
	return out, nil
}

func (p *Poller) get(ctx context.Context, url string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "ojo-de-dios/0.3 (educacional)")
	resp, err := p.hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return body, nil
}

// parseTLE parsea el formato de 3 líneas (nombre / línea1 / línea2).
func parseTLE(text string) []tleSat {
	lines := strings.Split(text, "\n")
	var out []tleSat
	for i := 0; i+2 < len(lines); i++ {
		l1 := strings.TrimSpace(lines[i+1])
		l2 := strings.TrimSpace(lines[i+2])
		if !strings.HasPrefix(l1, "1 ") || !strings.HasPrefix(l2, "2 ") {
			continue
		}
		norad := strings.TrimSpace(l1[2:7])
		out = append(out, tleSat{
			sat:   satellite.TLEToSat(l1, l2, satellite.GravityWGS84),
			norad: norad,
			name:  strings.TrimSpace(lines[i]),
		})
		i += 2
	}
	return out
}

// propagate calcula lat/lon/alt actuales + rumbo de pista para cada satélite.
func propagate(ctx context.Context, sink ingest.Sink, sats []tleSat) {
	now := time.Now().UTC()
	lat1, lon1, alt1, hdg := 0.0, 0.0, 0.0, 0.0

	for _, s := range sats {
		if ctx.Err() != nil {
			return
		}
		lat1, lon1, alt1, _ = llaAt(s.sat, now)
		if math.IsNaN(lat1) || math.Abs(lat1) > 90 || math.Abs(lon1) > 180 {
			continue // TLE corrupto o decaído → NaN
		}
		lat2, lon2, _, vKms := llaAt(s.sat, now.Add(10*time.Second))
		if !math.IsNaN(lat2) {
			hdg = bearingDeg(lat1, lon1, lat2, lon2)
		}
		altM := alt1 * 1000

		sink.Track(&model.Track{
			ID:       "sat:" + s.norad,
			Source:   "celestrak",
			Kind:     model.KindSatellite,
			Callsign: s.name,
			Lat:      lat1,
			Lon:      lon1,
			AltM:     altM,
			Heading:  hdg,
			SpeedMS:  vKms * 1000,
			Meta: map[string]any{
				"norad": s.norad, "alt_km": math.Round(alt1),
				"velocity_kms": math.Round(vKms*100) / 100,
			},
			UpdatedAt: now,
		})
	}
}

// llaAt propaga el satélite al instante t y devuelve lat/lon(deg)/alt(km)/vel(km/s).
func llaAt(sat satellite.Satellite, t time.Time) (lat, lon, altKm, vKms float64) {
	y, mo, d := t.UTC().Date()
	hh, mm, ss := t.UTC().Clock()
	pos, vel := satellite.Propagate(sat, y, int(mo), d, hh, mm, ss)
	gmst := satellite.GSTimeFromDate(y, int(mo), d, hh, mm, ss)
	alt, _, lla := satellite.ECIToLLA(pos, gmst)
	deg := satellite.LatLongDeg(lla)
	return deg.Latitude, deg.Longitude, alt, math.Sqrt(vel.X*vel.X + vel.Y*vel.Y + vel.Z*vel.Z)
}

func bearingDeg(lat1, lon1, lat2, lon2 float64) float64 {
	toRad := math.Pi / 180
	dLon := (lon2 - lon1) * toRad
	y := math.Sin(dLon) * math.Cos(lat2*toRad)
	x := math.Cos(lat1*toRad)*math.Sin(lat2*toRad) -
		math.Sin(lat1*toRad)*math.Cos(lat2*toRad)*math.Cos(dLon)
	return math.Mod(math.Atan2(y, x)*180/math.Pi+360, 360)
}
