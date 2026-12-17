// Package events agrupa fuentes keyless de eventos globales portadas de la
// versión "osint-eye" del proyecto: sismos USGS, volcanes en alerta, noticias
// GDELT geolocalizadas y el feed militar de adsb.lol (/v2/mil).
package events

import (
	"context"
	"fmt"
	"io"
	"log"
	"net/http"
	"time"

	"ojo/internal/ingest"
	"ojo/internal/model"
)

var hc = &http.Client{Timeout: 25 * time.Second}

func get(ctx context.Context, url string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "ojo-de-dios/0.2 (plataforma OSINT educativa)")
	resp, err := hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, 32<<20))
}

// fetcher es la parte por-fuente: fetch devuelve tracks ya normalizados.
type fetcher interface {
	fetch(ctx context.Context) ([]*model.Track, error)
}

// Poller implementa ingest.Connector corriendo un fetcher en ticker.
type Poller struct {
	name     string
	interval time.Duration
	f        fetcher
}

func New(name string, interval time.Duration, f fetcher) *Poller {
	return &Poller{name: name, interval: interval, f: f}
}

func (p *Poller) Name() string { return p.name }

func (p *Poller) Run(ctx context.Context, sink ingest.Sink) error {
	log.Printf("[%s] polling cada %s", p.name, p.interval)
	for {
		tracks, err := p.f.fetch(ctx)
		if err != nil {
			log.Printf("[%s] %v", p.name, err)
		} else {
			for _, t := range tracks {
				sink.Track(t)
			}
			log.Printf("[%s] %d entidades", p.name, len(tracks))
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(p.interval):
		}
	}
}
