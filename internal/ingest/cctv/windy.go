package cctv

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"ojo/internal/model"
)

// WindyFeed consume la Webcams API v3 de api.windy.com (key gratis).
type WindyFeed struct {
	APIKey   string
	MaxPages int
}

// windyPlayerEntry tolera los dos formatos de la API:
// "day": "https://..." (string) o "day": {"link":"...","embed":"..."} (objeto).
type windyPlayerEntry struct{ Link, Embed string }

func (e *windyPlayerEntry) UnmarshalJSON(b []byte) error {
	var s string
	if err := json.Unmarshal(b, &s); err == nil {
		e.Link = s
		return nil
	}
	type alias windyPlayerEntry
	return json.Unmarshal(b, (*alias)(e))
}

type windyResp struct {
	Total   int `json:"total"`
	Limit   int `json:"limit"`
	Offset  int `json:"offset"`
	Webcams []struct {
		WebcamID int64  `json:"webcamId"`
		Title    string `json:"title"`
		Status   string `json:"status"`
		Location struct {
			Latitude  float64 `json:"latitude"`
			Longitude float64 `json:"longitude"`
			City      string  `json:"city"`
			Region    string  `json:"region"`
			Country   string  `json:"country"`
		} `json:"location"`
		Images struct {
			Current struct {
				Preview   string `json:"preview"`
				Thumbnail string `json:"thumbnail"`
			} `json:"current"`
		} `json:"images"`
		Player struct {
			Day  windyPlayerEntry `json:"day"`
			Live windyPlayerEntry `json:"live"`
		} `json:"player"`
	} `json:"webcams"`
}

func (f *WindyFeed) Name() string { return "windy" }

func (f *WindyFeed) Fetch(ctx context.Context, hc *http.Client) ([]*model.Camera, error) {
	maxPages := f.MaxPages
	if maxPages <= 0 {
		maxPages = 20
	}
	const limit = 50
	var out []*model.Camera
	now := time.Now().UTC()
	for page := 0; page < maxPages; page++ {
		offset := page * limit
		u := fmt.Sprintf("https://api.windy.com/webcams/api/v3/webcams?limit=%d&offset=%d&include=images,location,player",
			limit, offset)

		var wr windyResp
		var lastErr error
		ok := false
		// hasta 3 intentos por página: Windy devuelve 400/5xx transitorios
		for attempt := 0; attempt < 3 && !ok; attempt++ {
			if attempt > 0 {
				select {
				case <-ctx.Done():
					return out, ctx.Err()
				case <-time.After(time.Duration(attempt) * 2 * time.Second):
				}
			}
			lastErr = fetchPage(ctx, hc, f.APIKey, u, &wr)
			ok = lastErr == nil
		}
		if !ok {
			return out, fmt.Errorf("página %d: %w", page, lastErr)
		}
		for _, w := range wr.Webcams {
			if w.Location.Latitude == 0 && w.Location.Longitude == 0 {
				continue
			}
			stream := w.Player.Day.Embed
			if stream == "" {
				stream = w.Player.Day.Link
			}
			if stream == "" {
				stream = w.Player.Live.Embed
			}
			if stream == "" {
				stream = w.Player.Live.Link
			}
			img := w.Images.Current.Preview
			if img == "" {
				img = w.Images.Current.Thumbnail
			}
			out = append(out, &model.Camera{
				ID:        fmt.Sprintf("cam:windy-%d", w.WebcamID),
				Source:    "windy",
				Name:      w.Title,
				Lat:       w.Location.Latitude,
				Lon:       w.Location.Longitude,
				ImageURL:  img,
				StreamURL: stream,
				Meta: map[string]any{
					"city":    w.Location.City,
					"region":  w.Location.Region,
					"country": w.Location.Country,
					"status":  w.Status,
				},
				UpdatedAt: now,
			})
		}
		if offset+len(wr.Webcams) >= wr.Total || len(wr.Webcams) == 0 {
			break
		}
	}
	return out, nil
}

func fetchPage(ctx context.Context, hc *http.Client, apiKey, u string, wr *windyResp) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return err
	}
	req.Header.Set("x-windy-api-key", apiKey)
	resp, err := hc.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized {
		return fmt.Errorf("HTTP 401 — la key no es del producto Webcams (crearla en api.windy.com/keys)")
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return json.NewDecoder(resp.Body).Decode(wr)
}
