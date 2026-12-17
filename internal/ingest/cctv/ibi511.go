package cctv

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"ojo/internal/model"
)

// IBI511Feed consume APIs de la familia Travel-IQ / ibi511
// (Ontario 511on.ca, Alberta 511.alberta.ca, 511NY...).
// Requieren developer key gratis; la URL debe incluirla: ?key=...&format=json
type IBI511Feed struct {
	URL    string // URL completa con key si aplica
	Source string // etiqueta corta: "on511", "ab511", "ny511"
}

// Respuesta JSON de ibi511: objeto raíz con array, o array directo.
type ibiView struct {
	ID          int64  `json:"Id"`
	URL         string `json:"Url"`
	Status      string `json:"Status"`
	Description string `json:"Description"`
}

type ibiCam struct {
	ID        int64   `json:"Id"`
	Source    string  `json:"Source"`
	Roadway   string  `json:"Roadway"`
	Direction string  `json:"Direction"`
	Latitude  float64 `json:"Latitude"`
	Longitude float64 `json:"Longitude"`
	Location  string  `json:"Location"`
	Views     struct {
		View []ibiView `json:"View"`
	} `json:"Views"`
}

func (f *IBI511Feed) Name() string {
	if f.Source != "" {
		return f.Source
	}
	return "ibi511"
}

func (f *IBI511Feed) Fetch(ctx context.Context, hc *http.Client) ([]*model.Camera, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, f.URL, nil)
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
	// La raíz puede ser array directo o {"Cameras":[...]} / {"Camera":[...]}
	var raw json.RawMessage
	if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
		return nil, err
	}
	var cams []ibiCam
	if err := json.Unmarshal(raw, &cams); err != nil {
		var wrap struct {
			Cameras []ibiCam `json:"Cameras"`
			Camera  []ibiCam `json:"Camera"`
		}
		if err2 := json.Unmarshal(raw, &wrap); err2 != nil || (len(wrap.Cameras) == 0 && len(wrap.Camera) == 0) {
			return nil, fmt.Errorf("formato ibi511 no reconocido")
		}
		cams = append(wrap.Cameras, wrap.Camera...)
	}
	src := f.Name()
	now := time.Now().UTC()
	out := make([]*model.Camera, 0, len(cams))
	for _, c := range cams {
		if c.Latitude == 0 && c.Longitude == 0 {
			continue
		}
		stream := ""
		for _, v := range c.Views.View {
			if v.URL != "" {
				stream = v.URL
				break
			}
		}
		name := c.Location
		if name == "" {
			name = fmt.Sprintf("%s %s", c.Roadway, c.Direction)
		}
		out = append(out, &model.Camera{
			ID:        fmt.Sprintf("cam:%s-%d", src, c.ID),
			Source:    src,
			Name:      name,
			Lat:       c.Latitude,
			Lon:       c.Longitude,
			StreamURL: stream,
			Meta: map[string]any{
				"roadway":   c.Roadway,
				"direction": c.Direction,
				"provider":  c.Source,
			},
			UpdatedAt: now,
		})
	}
	return out, nil
}
