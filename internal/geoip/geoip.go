// Package geoip resuelve IP→coordenadas con ip-api.com (gratis, sin key,
// 15 req/min, hasta 100 IPs por batch). Compartido por threatfeeds y
// hostwatch. Cachea resultados: una IP no cambia de sitio.
package geoip

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"sync"
	"time"
)

// Point es la ubicación aproximada de una IP pública.
type Point struct {
	Lat     float64
	Lon     float64
	Country string
	City    string
	ISP     string
}

// Resolver cachea y limita el rate de consultas a ip-api.
type Resolver struct {
	hc    *http.Client
	mu    sync.Mutex
	cache map[string]Point
	last  time.Time
}

func New() *Resolver {
	return &Resolver{
		hc:    &http.Client{Timeout: 20 * time.Second},
		cache: make(map[string]Point),
	}
}

// Resolve devuelve geo para las IPs públicas; privadas/reservadas se
// descartan (no geolocalizables). Cacheadas no vuelven a consultarse.
func (g *Resolver) Resolve(ctx context.Context, ips []string) map[string]Point {
	out := make(map[string]Point, len(ips))
	var pend []string
	g.mu.Lock()
	for _, ip := range ips {
		if p, ok := g.cache[ip]; ok {
			out[ip] = p
			continue
		}
		if parsed := net.ParseIP(ip); parsed == nil || parsed.IsPrivate() ||
			parsed.IsLoopback() || parsed.IsLinkLocalUnicast() || parsed.IsUnspecified() {
			continue
		}
		pend = append(pend, ip)
	}
	g.mu.Unlock()

	// ip-api batch: máx 100 por request, ~15 req/min → 4.5s entre batches.
	for i := 0; i < len(pend); i += 100 {
		end := i + 100
		if end > len(pend) {
			end = len(pend)
		}
		g.mu.Lock()
		last := g.last
		g.mu.Unlock()
		if wait := time.Until(last.Add(4500 * time.Millisecond)); wait > 0 {
			select {
			case <-ctx.Done():
				return out
			case <-time.After(wait):
			}
		}
		g.batch(ctx, pend[i:end], out)
		g.mu.Lock()
		g.last = time.Now()
		g.mu.Unlock()
	}
	return out
}

func (g *Resolver) batch(ctx context.Context, ips []string, out map[string]Point) {
	payload := make([]map[string]string, 0, len(ips))
	for _, ip := range ips {
		payload = append(payload, map[string]string{
			"query":  ip,
			"fields": "status,lat,lon,country,city,isp,query",
		})
	}
	body, _ := json.Marshal(payload)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		"http://ip-api.com/batch", bytes.NewReader(body))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := g.hc.Do(req)
	if err != nil {
		return
	}
	defer resp.Body.Close()
	var rows []struct {
		Status  string  `json:"status"`
		Lat     float64 `json:"lat"`
		Lon     float64 `json:"lon"`
		Country string  `json:"country"`
		City    string  `json:"city"`
		ISP     string  `json:"isp"`
		Query   string  `json:"query"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&rows); err != nil {
		return
	}
	g.mu.Lock()
	for _, r := range rows {
		if r.Status != "success" {
			continue
		}
		p := Point{Lat: r.Lat, Lon: r.Lon, Country: r.Country, City: r.City, ISP: r.ISP}
		g.cache[r.Query] = p
		out[r.Query] = p
	}
	g.mu.Unlock()
}

// SelfGeo localiza la IP pública propia — destino de los arcos de ataque.
func SelfGeo(ctx context.Context) (Point, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		"http://ip-api.com/json/?fields=status,lat,lon,country,city,isp,query", nil)
	if err != nil {
		return Point{}, "", err
	}
	resp, err := (&http.Client{Timeout: 15 * time.Second}).Do(req)
	if err != nil {
		return Point{}, "", err
	}
	defer resp.Body.Close()
	var r struct {
		Status  string  `json:"status"`
		Lat     float64 `json:"lat"`
		Lon     float64 `json:"lon"`
		Country string  `json:"country"`
		City    string  `json:"city"`
		ISP     string  `json:"isp"`
		Query   string  `json:"query"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&r); err != nil {
		return Point{}, "", err
	}
	if r.Status != "success" {
		return Point{}, "", fmt.Errorf("ip-api status=%s", r.Status)
	}
	return Point{Lat: r.Lat, Lon: r.Lon, Country: r.Country, City: r.City, ISP: r.ISP}, r.Query, nil
}
