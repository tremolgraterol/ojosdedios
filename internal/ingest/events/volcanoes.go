package events

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"ojo/internal/model"
)

// Volcanoes consume el estado de volcanes USGS (vhpstatus) — solo los que
// están en ADVISORY/WATCH/WARNING, no los normales.
type Volcanoes struct{}

func (Volcanoes) fetch(ctx context.Context) ([]*model.Track, error) {
	body, err := get(ctx, "https://volcanoes.usgs.gov/vsc/api/volcanoApi/vhpstatus")
	if err != nil {
		return nil, err
	}
	var raw []struct {
		Name        string  `json:"vName"`
		Lat         float64 `json:"lat"`
		Long        float64 `json:"long"`
		AlertLevel  string  `json:"alertLevel"`
		ColorCode   string  `json:"colorCode"`
		Synopsis    string  `json:"noticeSynopsis"`
		Threat      string  `json:"nvewsThreat"`
		Observatory string  `json:"obs"`
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	var out []*model.Track
	for _, v := range raw {
		level := strings.ToUpper(strings.TrimSpace(v.AlertLevel))
		if level != "ADVISORY" && level != "WATCH" && level != "WARNING" {
			continue
		}
		out = append(out, &model.Track{
			ID:       "volcano:" + v.Name,
			Source:   "volcanoes",
			Kind:     model.KindVolcano,
			Callsign: "🌋 " + v.Name + " — " + level,
			Lat:      v.Lat,
			Lon:      v.Long,
			Meta: map[string]any{
				"alert_level": level, "color_code": v.ColorCode,
				"synopsis": v.Synopsis, "threat": v.Threat,
				"observatory": v.Observatory,
				"headline": v.Name + ": " + level,
				"severity": map[string]string{"WARNING": "significant", "WATCH": "moderate"}[level],
			},
			UpdatedAt: now,
		})
	}
	return out, nil
}
