package adsb

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"ojo/internal/ingest"
	"ojo/internal/model"
)

const (
	feetToMeters = 0.3048
	knotsToMS    = 0.514444
)

// Point es un centro de consulta + radio en millas náuticas (máx 250).
type Point struct {
	Lat      float64
	Lon      float64
	RadiusNM float64
}

// ParsePoint parsea "lat:lon:radius_nm".
func ParsePoint(s string) (Point, error) {
	parts := strings.Split(s, ":")
	if len(parts) != 3 {
		return Point{}, fmt.Errorf("formato inválido %q (esperado lat:lon:radius_nm)", s)
	}
	var p Point
	var err error
	if p.Lat, err = strconv.ParseFloat(parts[0], 64); err != nil {
		return Point{}, fmt.Errorf("lat inválida en %q", s)
	}
	if p.Lon, err = strconv.ParseFloat(parts[1], 64); err != nil {
		return Point{}, fmt.Errorf("lon inválida en %q", s)
	}
	if p.RadiusNM, err = strconv.ParseFloat(parts[2], 64); err != nil {
		return Point{}, fmt.Errorf("radio inválido en %q", s)
	}
	if p.RadiusNM > 250 {
		p.RadiusNM = 250
	}
	return p, nil
}

// v2 format (adsb.lol / adsb.one / airplanes.live / ADS-B Exchange compatible).
type acJSON struct {
	Hex     string          `json:"hex"`
	Flight  string          `json:"flight"`
	Reg     string          `json:"r"`
	Type    string          `json:"t"`
	Lat     float64         `json:"lat"`
	Lon     float64         `json:"lon"`
	AltBaro json.RawMessage `json:"alt_baro"`
	AltGeom float64         `json:"alt_geom"`
	GS      float64         `json:"gs"`
	Track   float64         `json:"track"`
	Squawk  string          `json:"squawk"`
	Cat     string          `json:"category"`
	DBFlags int             `json:"dbFlags"`
}

type v2Response struct {
	Ac []acJSON `json:"ac"`
}

// Poller consulta una API compatible con ADS-B Exchange v2 por punto+radio.
// Reparte los puntos entre los espejos configurados (cada host tiene su
// propio rate limit) y rota la asignación cada ciclo.
type Poller struct {
	bases    []string
	points   []Point
	interval time.Duration
	hc       *http.Client
	cycleN   int
}

func New(bases []string, points []Point, interval time.Duration) *Poller {
	if interval < 5*time.Second {
		interval = 5 * time.Second
	}
	clean := make([]string, 0, len(bases))
	for _, b := range bases {
		if b = strings.TrimSpace(b); b != "" {
			clean = append(clean, b)
		}
	}
	if len(clean) == 0 {
		clean = []string{"https://api.adsb.lol"}
	}
	return &Poller{
		bases:    clean,
		points:   points,
		interval: interval,
		hc:       &http.Client{Timeout: 20 * time.Second},
	}
}

func (p *Poller) Name() string { return "adsb" }

func (p *Poller) Run(ctx context.Context, sink ingest.Sink) error {
	log.Printf("[adsb] polling %v cada %s (%d puntos)", p.bases, p.interval, len(p.points))
	for {
		p.cycle(ctx, sink)
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(p.interval):
		}
	}
}

func (p *Poller) cycle(ctx context.Context, sink ingest.Sink) {
	for i, pt := range p.points {
		if ctx.Err() != nil {
			return
		}
		base := p.bases[(i+p.cycleN)%len(p.bases)]
		n, err := p.fetch(ctx, sink, base, pt)
		if err != nil {
			log.Printf("[adsb] %s %g,%g: %v", base, pt.Lat, pt.Lon, err)
		} else {
			log.Printf("[adsb] %s %g,%g r%gnm -> %d aeronaves", base, pt.Lat, pt.Lon, pt.RadiusNM, n)
		}
		// límite de cortesía: adsb.lol rate-limita duro (429 en ~50% si se
		// le pide cada ~2.4s). 2s entre requests = ~1 req/6s por host con 3.
		select {
		case <-ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
	p.cycleN++
}

// urlFor construye la URL de consulta. Si la base contiene los placeholders
// {lat}, {lon}, {r} se sustituyen; si no, se asume el path v2 estándar.
func urlFor(base string, pt Point) string {
	lat := strconv.FormatFloat(pt.Lat, 'g', -1, 64)
	lon := strconv.FormatFloat(pt.Lon, 'g', -1, 64)
	r := strconv.FormatFloat(pt.RadiusNM, 'g', -1, 64)
	if strings.Contains(base, "{lat}") {
		u := strings.ReplaceAll(base, "{lat}", lat)
		u = strings.ReplaceAll(u, "{lon}", lon)
		return strings.ReplaceAll(u, "{r}", r)
	}
	return fmt.Sprintf("%s/v2/point/%s/%s/%s", strings.TrimRight(base, "/"), lat, lon, r)
}

func (p *Poller) fetch(ctx context.Context, sink ingest.Sink, base string, pt Point) (int, error) {
	url := urlFor(base, pt)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return 0, err
	}
	resp, err := p.hc.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var vr v2Response
	if err := json.NewDecoder(resp.Body).Decode(&vr); err != nil {
		return 0, err
	}
	now := time.Now().UTC()
	for _, a := range vr.Ac {
		if a.Lat == 0 && a.Lon == 0 {
			continue
		}
		alt, onGround := parseAlt(a.AltBaro, a.AltGeom)
		meta := map[string]any{
			"reg":      a.Reg,
			"icaoType": a.Type,
			"squawk":   a.Squawk,
			"category": a.Cat,
		}
		if a.DBFlags&1 != 0 {
			meta["military"] = true
		}
		sink.Track(&model.Track{
			ID:        "icao:" + strings.ToLower(a.Hex),
			Source:    "adsb",
			Kind:      model.KindAircraft,
			Callsign:  strings.TrimSpace(a.Flight),
			Lat:       a.Lat,
			Lon:       a.Lon,
			AltM:      alt * feetToMeters,
			Heading:   a.Track,
			SpeedMS:   a.GS * knotsToMS,
			OnGround:  onGround,
			Meta:      meta,
			UpdatedAt: now,
		})
	}
	return len(vr.Ac), nil
}

// alt_baro puede ser número (pies) o la cadena "ground".
func parseAlt(raw json.RawMessage, altGeom float64) (altFeet float64, onGround bool) {
	if len(raw) == 0 {
		return altGeom, false
	}
	if raw[0] == '"' {
		var s string
		if json.Unmarshal(raw, &s) == nil && s == "ground" {
			return 0, true
		}
		return altGeom, false
	}
	var f float64
	if json.Unmarshal(raw, &f) == nil {
		return f, false
	}
	return altGeom, false
}
