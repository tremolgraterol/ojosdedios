// Package sfbay consume el feed de eventos de tráfico de 511 SF Bay Area
// (Open511): accidentes, cierres, obras y riesgos con geolocalización.
package sfbay

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"time"

	"ojo/internal/ingest"
	"ojo/internal/model"
)

const eventsURL = "http://api.511.org/traffic/events"

type Poller struct {
	APIKey   string
	Interval time.Duration
	hc       *http.Client
}

func New(apiKey string, interval time.Duration) *Poller {
	if interval <= 0 {
		interval = 5 * time.Minute
	}
	return &Poller{APIKey: apiKey, Interval: interval, hc: &http.Client{Timeout: 30 * time.Second}}
}

func (p *Poller) Name() string { return "sfbay511" }

func (p *Poller) Run(ctx context.Context, sink ingest.Sink) error {
	log.Printf("[sfbay511] polling cada %s", p.Interval)
	for {
		n, err := p.fetch(ctx, sink)
		if err != nil {
			log.Printf("[sfbay511] %v", err)
		} else {
			log.Printf("[sfbay511] %d eventos activos", n)
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(p.Interval):
		}
	}
}

type sfEvent struct {
	ID          string   `json:"id"`
	Status      string   `json:"status"`
	Headline    string   `json:"headline"`
	EventType   string   `json:"event_type"`
	Subtypes    []string `json:"event_subtypes"`
	Severity    string   `json:"severity"`
	Geography   struct {
		Type        string    `json:"type"`
		Coordinates []float64 `json:"coordinates"`
	} `json:"geography"`
	Roads []struct {
		Name      string `json:"name"`
		From      string `json:"from"`
		Direction string `json:"direction"`
		State     string `json:"state"`
	} `json:"roads"`
	Areas []struct {
		Name string `json:"name"`
	} `json:"areas"`
}

func (p *Poller) fetch(ctx context.Context, sink ingest.Sink) (int, error) {
	u := fmt.Sprintf("%s?api_key=%s&format=json", eventsURL, p.APIKey)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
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
	body, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return 0, err
	}
	var wrapper struct {
		Events []sfEvent `json:"events"`
	}
	var evs []sfEvent
	if err := json.Unmarshal(body, &wrapper); err != nil || wrapper.Events == nil {
		var flat []sfEvent
		if err2 := json.Unmarshal(body, &flat); err2 != nil {
			return 0, err
		}
		evs = flat
	} else {
		evs = wrapper.Events
	}

	now := time.Now().UTC()
	n := 0
	for _, e := range evs {
		if e.Status != "ACTIVE" || len(e.Geography.Coordinates) < 2 {
			continue
		}
		lon, lat := e.Geography.Coordinates[0], e.Geography.Coordinates[1]
		if lat == 0 && lon == 0 {
			continue
		}
		name := e.EventType
		if len(e.Roads) > 0 && e.Roads[0].Name != "" {
			name = e.Roads[0].Name + " · " + e.EventType
		}
		area := ""
		if len(e.Areas) > 0 {
			area = e.Areas[0].Name
		}
		sink.Track(&model.Track{
			ID:       "ev:" + e.ID,
			Source:   "sfbay511",
			Kind:     model.KindEvent,
			Callsign: name,
			Lat:      lat,
			Lon:      lon,
			Meta: map[string]any{
				"headline": e.Headline,
				"severity": e.Severity,
				"subtypes": e.Subtypes,
				"area":     area,
				"status":   e.Status,
			},
			UpdatedAt: now,
		})
		n++
	}
	return n, nil
}
