package events

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"ojo/internal/model"
)

// USGS consume el feed de sismos (magnitud ≥2.5, últimas 24h) — keyless.
type USGS struct{}

func (USGS) fetch(ctx context.Context) ([]*model.Track, error) {
	body, err := get(ctx,
		"https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson")
	if err != nil {
		return nil, err
	}
	var fc struct {
		Features []struct {
			ID         string `json:"id"`
			Properties struct {
				Mag     float64 `json:"mag"`
				Place   string  `json:"place"`
				Time    int64   `json:"time"`
				URL     string  `json:"url"`
				Tsunami int     `json:"tsunami"`
			} `json:"properties"`
			Geometry struct {
				Coordinates []float64 `json:"coordinates"` // [lon, lat, depthKm]
			} `json:"geometry"`
		} `json:"features"`
	}
	if err := json.Unmarshal(body, &fc); err != nil {
		return nil, err
	}
	out := make([]*model.Track, 0, len(fc.Features))
	for _, f := range fc.Features {
		if len(f.Geometry.Coordinates) < 2 {
			continue
		}
		depth := 0.0
		if len(f.Geometry.Coordinates) > 2 {
			depth = f.Geometry.Coordinates[2]
		}
		sev := "minor"
		if f.Properties.Mag >= 5.5 {
			sev = "significant"
		} else if f.Properties.Mag >= 4.5 {
			sev = "moderate"
		}
		out = append(out, &model.Track{
			ID:     "usgs:" + f.ID,
			Source: "usgs",
			Kind:   model.KindQuake,
			Callsign: fmt.Sprintf("M%.1f %s", f.Properties.Mag, f.Properties.Place),
			Lat:      f.Geometry.Coordinates[1],
			Lon:      f.Geometry.Coordinates[0],
			AltM:     -depth * 1000, // hipocentro (bajo superficie)
			Meta: map[string]any{
				"mag": f.Properties.Mag, "place": f.Properties.Place,
				"depth_km": depth, "tsunami": f.Properties.Tsunami > 0,
				"url": f.Properties.URL, "severity": sev,
				"headline": fmt.Sprintf("M%.1f — %s", f.Properties.Mag, f.Properties.Place),
			},
			UpdatedAt: time.UnixMilli(f.Properties.Time).UTC(),
		})
	}
	return out, nil
}
