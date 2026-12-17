package cctv

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"ojo/internal/model"
)

// NYCDotFeed consume https://webcams.nyctmc.org/api/cameras (sin key,
// geo-bloqueado a IPs de EE.UU.).
type NYCDotFeed struct {
	URL string
}

type nycCam struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	Latitude  float64 `json:"latitude"`
	Longitude float64 `json:"longitude"`
	Area      string  `json:"area"`
	IsOnline  string  `json:"isOnline"`
	ImageURL  string  `json:"imageUrl"`
}

func (f *NYCDotFeed) Name() string { return "nycdot" }

func (f *NYCDotFeed) Fetch(ctx context.Context, hc *http.Client) ([]*model.Camera, error) {
	u := f.URL
	if u == "" {
		u = "https://webcams.nyctmc.org/api/cameras"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	resp, err := hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var raw []nycCam
	if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	out := make([]*model.Camera, 0, len(raw))
	for _, c := range raw {
		if c.Latitude == 0 && c.Longitude == 0 {
			continue
		}
		out = append(out, &model.Camera{
			ID:       "cam:nycdot-" + c.ID,
			Source:   "nycdot",
			Name:     c.Name,
			Lat:      c.Latitude,
			Lon:      c.Longitude,
			ImageURL: c.ImageURL,
			Meta: map[string]any{
				"area":   c.Area,
				"online": c.IsOnline == "true",
			},
			UpdatedAt: now,
		})
	}
	return out, nil
}
