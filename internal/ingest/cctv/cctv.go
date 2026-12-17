package cctv

import (
	"context"
	"log"
	"net/http"
	"time"

	"ojo/internal/ingest"
	"ojo/internal/model"
)

// FeedAdapter devuelve cámaras de una fuente concreta.
type FeedAdapter interface {
	Name() string
	Fetch(ctx context.Context, hc *http.Client) ([]*model.Camera, error)
}

// Poller refresca periódicamente un conjunto de feeds de cámaras.
type Poller struct {
	feeds    []FeedAdapter
	interval time.Duration
	hc       *http.Client
}

func New(feeds []FeedAdapter, interval time.Duration) *Poller {
	if interval < time.Minute {
		interval = time.Minute
	}
	return &Poller{feeds: feeds, interval: interval, hc: &http.Client{Timeout: 30 * time.Second}}
}

func (p *Poller) Name() string { return "cctv" }

func (p *Poller) Run(ctx context.Context, sink ingest.Sink) error {
	for {
		for _, f := range p.feeds {
			cams, err := f.Fetch(ctx, p.hc)
			if err != nil {
				log.Printf("[cctv:%s] %v", f.Name(), err)
			}
			// emitir igual aunque haya error: puede haber resultados parciales
			if len(cams) > 0 {
				log.Printf("[cctv:%s] %d cámaras", f.Name(), len(cams))
				sink.Cameras(cams)
			}
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(p.interval):
		}
	}
}
