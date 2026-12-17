// Package osint expone búsquedas bajo demanda de hosts indexados como
// posibles cámaras IP. Devuelve SOLO metadatos de escaneo público
// (ip, puerto, producto, geo aproximada) — no accede a streams.
package osint

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"ojo/internal/geo"
	"ojo/internal/model"
)

// Searcher implementa una fuente OSINT de hosts/cámaras.
type Searcher interface {
	Name() string
	CamerasNear(ctx context.Context, lat, lon, radiusKm float64) ([]*model.Camera, error)
}

// ---- Shodan ----

type Shodan struct {
	Key string
	hc  *http.Client
}

func NewShodan(key string) *Shodan {
	return &Shodan{Key: key, hc: &http.Client{Timeout: 30 * time.Second}}
}

func (s *Shodan) Name() string { return "shodan" }

type shodanResp struct {
	Matches []struct {
		IPStr    string  `json:"ip_str"`
		Port     int     `json:"port"`
		Product  string  `json:"product"`
		Org      string  `json:"org"`
		Host     string  `json:"hostnames"`
		Location struct {
			Latitude  float64 `json:"latitude"`
			Longitude float64 `json:"longitude"`
			City      string  `json:"city"`
			Country   string  `json:"country_name"`
		} `json:"location"`
		Data string `json:"data"`
	} `json:"matches"`
	Error string `json:"error"`
}

func (s *Shodan) CamerasNear(ctx context.Context, lat, lon, radiusKm float64) ([]*model.Camera, error) {
	if radiusKm <= 0 {
		radiusKm = 50
	}
	q := fmt.Sprintf(`port:554 has_screenshot:true geo:%g,%g,%g`, lat, lon, radiusKm)
	u := "https://api.shodan.io/shodan/host/search?key=" + url.QueryEscape(s.Key) +
		"&query=" + url.QueryEscape(q)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	resp, err := s.hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var sr shodanResp
	if err := json.NewDecoder(resp.Body).Decode(&sr); err != nil {
		return nil, err
	}
	if sr.Error != "" {
		return nil, fmt.Errorf("shodan: %s", sr.Error)
	}
	now := time.Now().UTC()
	var out []*model.Camera
	for _, m := range sr.Matches {
		name := m.Product
		if name == "" {
			name = "RTSP host"
		}
		out = append(out, &model.Camera{
			ID:     fmt.Sprintf("cam:shodan-%s-%d", strings.ReplaceAll(m.IPStr, ".", "-"), m.Port),
			Source: "shodan",
			Name:   name,
			Lat:    m.Location.Latitude,
			Lon:    m.Location.Longitude,
			Meta: map[string]any{
				"ip":      m.IPStr,
				"port":    m.Port,
				"org":     m.Org,
				"city":    m.Location.City,
				"country": m.Location.Country,
				"osint":   true,
			},
			UpdatedAt: now,
		})
	}
	return out, nil
}

// ---- Censys (Search API v2, basic auth) ----

type Censys struct {
	APIID     string
	APISecret string
	hc        *http.Client
}

func NewCensys(id, secret string) *Censys {
	return &Censys{APIID: id, APISecret: secret, hc: &http.Client{Timeout: 30 * time.Second}}
}

func (c *Censys) Name() string { return "censys" }

type censysResp struct {
	Result struct {
		Hits []struct {
			IP       string `json:"ip"`
			Location struct {
				Coordinates struct {
					Latitude  float64 `json:"latitude"`
					Longitude float64 `json:"longitude"`
				} `json:"coordinates"`
				City    string `json:"city"`
				Country string `json:"country"`
			} `json:"location"`
			Services []struct {
				Port        int    `json:"port"`
				ServiceName string `json:"service_name"`
				Software    []struct {
					Product string `json:"product"`
				} `json:"software"`
			} `json:"services"`
		} `json:"hits"`
	} `json:"result"`
	Error string `json:"error"`
}

// ---- Netlas (app.netlas.io, header X-Api-Key) ----

type Netlas struct {
	Key string
	hc  *http.Client
}

func NewNetlas(key string) *Netlas {
	return &Netlas{Key: key, hc: &http.Client{Timeout: 30 * time.Second}}
}

func (n *Netlas) Name() string { return "netlas" }

type netlasResp struct {
	Items []struct {
		Data struct {
			IP   string `json:"ip"`
			Port int    `json:"port"`
			URI  string `json:"uri"`
			Host string `json:"host"`
			ISP  string `json:"isp"`
			Tag  []struct {
				Name string `json:"name"`
			} `json:"tag"`
			Geo  struct {
				Location struct {
					Lat float64 `json:"lat"`
					Lon float64 `json:"lon"`
				} `json:"location"`
				Country string `json:"country"`
			} `json:"geo"`
			HTTP struct {
				Title string `json:"title"`
			} `json:"http"`
		} `json:"data"`
	} `json:"items"`
}

func tagNames(tags []struct{ Name string `json:"name"` }) []string {
	out := make([]string, 0, len(tags))
	for _, t := range tags {
		if t.Name != "" {
			out = append(out, t.Name)
		}
	}
	return out
}

func (n *Netlas) CamerasNear(ctx context.Context, lat, lon, radiusKm float64) ([]*model.Camera, error) {
	if radiusKm <= 0 {
		radiusKm = 50
	}
	maxM := radiusKm * 1000
	dLat := geo.DegLatSpan(radiusKm * 1000)
	dLon := geo.DegLonSpan(radiusKm*1000, lat)
	// bounding box server-side + haversine exacto client-side.
	// Los bounds van comillados: el parser de Netlas no acepta negativos sueltos.
	q := fmt.Sprintf(`port:554 AND geo.location.lat:["%g" TO "%g"] AND geo.location.lon:["%g" TO "%g"]`,
		lat-dLat, lat+dLat, lon-dLon, lon+dLon)
	now := time.Now().UTC()
	var out []*model.Camera
	for start := 0; start < 60; start += 20 {
		u := fmt.Sprintf("https://app.netlas.io/api/responses/?q=%s&source=responses&start=%d",
			url.QueryEscape(q), start)
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("X-Api-Key", n.Key)
		resp, err := n.hc.Do(req)
		if err != nil {
			return nil, err
		}
		var nr netlasResp
		err = json.NewDecoder(resp.Body).Decode(&nr)
		resp.Body.Close()
		if err != nil {
			return out, err
		}
		if len(nr.Items) == 0 {
			break
		}
		for _, it := range nr.Items {
			d := it.Data
			if d.Geo.Location.Lat == 0 && d.Geo.Location.Lon == 0 {
				continue
			}
			if geo.HaversineM(lat, lon, d.Geo.Location.Lat, d.Geo.Location.Lon) > maxM {
				continue
			}
			name := d.HTTP.Title
			if name == "" {
				name = "RTSP host"
			}
			out = append(out, &model.Camera{
				ID:     fmt.Sprintf("cam:netlas-%s-%d", strings.ReplaceAll(d.IP, ".", "-"), d.Port),
				Source: "netlas",
				Name:   name,
				Lat:    d.Geo.Location.Lat,
				Lon:    d.Geo.Location.Lon,
				Meta: map[string]any{
					"ip":      d.IP,
					"port":    d.Port,
					"isp":     d.ISP,
					"uri":     d.URI,
					"tags":    tagNames(d.Tag),
					"country": d.Geo.Country,
					"osint":   true,
				},
				UpdatedAt: now,
			})
		}
	}
	return out, nil
}

func (c *Censys) CamerasNear(ctx context.Context, lat, lon, radiusKm float64) ([]*model.Camera, error) {
	if radiusKm <= 0 {
		radiusKm = 50
	}
	dLat := geo.DegLatSpan(radiusKm * 1000)
	dLon := geo.DegLonSpan(radiusKm*1000, lat)
	q := fmt.Sprintf("services.port=554 and location.latitude: [%g TO %g] and location.longitude: [%g TO %g]",
		lat-dLat, lat+dLat, lon-dLon, lon+dLon)
	u := "https://search.censys.io/api/v2/hosts/search?q=" + url.QueryEscape(q) + "&per_page=100"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.SetBasicAuth(c.APIID, c.APISecret)
	resp, err := c.hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var cr censysResp
	if err := json.NewDecoder(resp.Body).Decode(&cr); err != nil {
		return nil, err
	}
	if cr.Error != "" {
		return nil, fmt.Errorf("censys: %s", cr.Error)
	}
	now := time.Now().UTC()
	var out []*model.Camera
	for _, h := range cr.Result.Hits {
		product, port := "", 0
		for _, sv := range h.Services {
			port = sv.Port
			for _, sw := range sv.Software {
				if sw.Product != "" {
					product = sw.Product
					break
				}
			}
			if product != "" {
				break
			}
		}
		name := product
		if name == "" {
			name = "RTSP host"
		}
		out = append(out, &model.Camera{
			ID:     fmt.Sprintf("cam:censys-%s-%d", strings.ReplaceAll(h.IP, ".", "-"), port),
			Source: "censys",
			Name:   name,
			Lat:    h.Location.Coordinates.Latitude,
			Lon:    h.Location.Coordinates.Longitude,
			Meta: map[string]any{
				"ip":      h.IP,
				"port":    port,
				"city":    h.Location.City,
				"country": h.Location.Country,
				"osint":   true,
			},
			UpdatedAt: now,
		})
	}
	return out, nil
}

