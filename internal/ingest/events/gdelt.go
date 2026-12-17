package events

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"ojo/internal/model"
)

// EONET (NASA Earth Observatory Natural Event Tracker): fenómenos
// geolocalizados en curso — incendios, tormentas severas, volcanes,
// hielo marino, sequías. Keyless. Reemplaza al GDELT geo API (muerto).
type GDELT struct{ Query string } // Query sin uso — compat de config

type eonetResp struct {
	Events []struct {
		ID         string `json:"id"`
		Title      string `json:"title"`
		Link       string `json:"link"`
		Categories []struct {
			Title string `json:"title"`
		} `json:"categories"`
		Geometry []struct {
			Date        string    `json:"date"`
			Coordinates []float64 `json:"coordinates"`
		} `json:"geometry"`
	} `json:"events"`
}

func (g GDELT) fetch(ctx context.Context) ([]*model.Track, error) {
	u := "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=300"
	body, err := get(ctx, u)
	if err != nil {
		return nil, err
	}
	var res eonetResp
	if err := json.Unmarshal(body, &res); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	out := make([]*model.Track, 0, len(res.Events))
	for _, e := range res.Events {
		if len(e.Geometry) == 0 {
			continue
		}
		// último fix del evento (EONET ordena cronológicamente)
		geo := e.Geometry[len(e.Geometry)-1]
		if len(geo.Coordinates) < 2 {
			continue
		}
		cat := ""
		if len(e.Categories) > 0 {
			cat = e.Categories[0].Title
		}
		out = append(out, &model.Track{
			ID:       "eonet:" + e.ID,
			Source:   "eonet",
			Kind:     model.KindNews,
			Callsign: trunc(e.Title, 80),
			Lat:      geo.Coordinates[1],
			Lon:      geo.Coordinates[0],
			Meta: map[string]any{
				"headline": e.Title,
				"url":      e.Link,
				"category": cat,
				"date":     geo.Date,
			},
			UpdatedAt: now,
		})
	}
	return out, nil
}

func trunc(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return strings.TrimSpace(s[:n-1]) + "…"
}
