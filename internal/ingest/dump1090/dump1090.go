// Package dump1090 consume el aircraft.json de cualquier receptor local
// dump1090/readsb/tar1090 (el formato estándar de feeders ADS-B).
// Útil cuando tengas un RTL-SDR propio: apunta DUMP1090_URL a la IP local
// del receptor y sus detecciones entran al pipeline con fuente "dump1090".
package dump1090

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"ojo/internal/ingest"
	"ojo/internal/model"
)

const knotsToMS = 0.514444
const feetToMeters = 0.3048

type Poller struct {
	URL      string // ej: http://192.168.1.50:8080/data/aircraft.json
	Interval time.Duration
	hc       *http.Client
}

func New(url string, interval time.Duration) *Poller {
	if interval <= 0 {
		interval = 5 * time.Second
	}
	return &Poller{URL: url, Interval: interval, hc: &http.Client{Timeout: 10 * time.Second}}
}

func (p *Poller) Name() string { return "dump1090" }

func (p *Poller) Run(ctx context.Context, sink ingest.Sink) error {
	log.Printf("[dump1090] polling %s cada %s", p.URL, p.Interval)
	for {
		n, err := p.fetch(ctx, sink)
		if err != nil {
			log.Printf("[dump1090] %v", err)
		} else {
			log.Printf("[dump1090] %d aeronaves", n)
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(p.Interval):
		}
	}
}

type aircraft struct {
	Hex      string          `json:"hex"`
	Flight   string          `json:"flight"`
	Lat      float64         `json:"lat"`
	Lon      float64         `json:"lon"`
	AltBaro  json.RawMessage `json:"alt_baro"`
	Track    float64         `json:"track"`
	GS       float64         `json:"gs"`
	Squawk   string          `json:"squawk"`
	Category string          `json:"category"`
	RSSI     float64         `json:"rssi"`
	Seen     float64         `json:"seen"`
	MLAT     []string        `json:"mlat"`
}

func (p *Poller) fetch(ctx context.Context, sink ingest.Sink) (int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.URL, nil)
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
	var out struct {
		Aircraft []aircraft `json:"aircraft"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return 0, err
	}
	now := time.Now().UTC()
	n := 0
	for _, a := range out.Aircraft {
		if a.Lat == 0 && a.Lon == 0 {
			continue
		}
		alt, onGround := parseAlt(a.AltBaro)
		meta := map[string]any{
			"reg": a.Hex, "category": a.Category,
			"squawk": a.Squawk, "rssi": a.RSSI,
		}
		if len(a.MLAT) > 0 {
			meta["mlat"] = true // posición por multilateración, no ADS-B directo
		}
		sink.Track(&model.Track{
			ID:        "icao:" + strings.ToLower(a.Hex),
			Source:    "dump1090",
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
		n++
	}
	return n, nil
}

// alt_baro puede ser número (pies) o la cadena "ground".
func parseAlt(raw json.RawMessage) (altFeet float64, onGround bool) {
	if len(raw) == 0 {
		return 0, false
	}
	if raw[0] == '"' {
		var s string
		if json.Unmarshal(raw, &s) == nil && s == "ground" {
			return 0, true
		}
		return 0, false
	}
	json.Unmarshal(raw, &altFeet)
	return altFeet, false
}
