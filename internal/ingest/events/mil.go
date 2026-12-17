package events

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"ojo/internal/model"
)

// Mil consume https://api.adsb.lol/v2/mil — feed global de aeronaves militares
// vía receptores voluntarios (la fuente clásica para tankers/ISR/VIP).
type Mil struct{}

func (Mil) fetch(ctx context.Context) ([]*model.Track, error) {
	body, err := get(ctx, "https://api.adsb.lol/v2/mil")
	if err != nil {
		return nil, err
	}
	var resp struct {
		Ac []struct {
			Hex    string  `json:"hex"`
			Flight string  `json:"flight"`
			Lat    float64 `json:"lat"`
			Lon    float64 `json:"lon"`
			Alt    any     `json:"alt_baro"` // pies o "ground"
			GS     float64 `json:"gs"`       // nudos
			Track  float64 `json:"track"`
			Type   string  `json:"t"`
			Reg    string  `json:"r"`
			Squawk string  `json:"squawk"`
			Cat    string  `json:"category"`
		} `json:"ac"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	out := make([]*model.Track, 0, len(resp.Ac))
	for _, a := range resp.Ac {
		if a.Lat == 0 && a.Lon == 0 {
			continue
		}
		altM := 0.0
		onGround := false
		switch v := a.Alt.(type) {
		case float64:
			altM = v * 0.3048
		case string:
			onGround = v == "ground"
		}
		cs := a.Flight
		if cs == "" {
			cs = a.Hex
		}
		out = append(out, &model.Track{
			// Mismo ID que el feed civil ("icao:<hex>"): adsb.lol /v2/mil
			// reporta aviones que también salen en el feed general — con
			// el mismo ID el store los FUSIONA (meta militar persiste) en
			// vez de pintar el mismo avión dos veces.
			ID:       "icao:" + strings.ToLower(a.Hex),
			Source:   "adsb_mil",
			Kind:     model.KindAircraft,
			Callsign: cs,
			Lat:      a.Lat, Lon: a.Lon,
			AltM: altM, Heading: a.Track, SpeedMS: a.GS * 0.514444,
			Meta: map[string]any{
				"military": true, "icaoType": a.Type, "reg": a.Reg,
				"squawk": a.Squawk, "category": a.Cat,
				"on_ground": onGround,
			},
			UpdatedAt: now,
		})
	}
	return out, nil
}
