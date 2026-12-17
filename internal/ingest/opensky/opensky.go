package opensky

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"ojo/internal/ingest"
	"ojo/internal/model"
)

const (
	tokenURL   = "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token"
	statesURL  = "https://opensky-network.org/api/states/all"
	flightsURL = "https://opensky-network.org/api/flights/aircraft"
)

// RouteLookup resuelve origen/destino estimado de un vuelo via /api/flights/aircraft
// (datos del propio OpenSky, no requiere FlightAware). Cachea 6h por ICAO24.
type RouteLookup struct {
	tm    *tokenManager
	hc    *http.Client
	mu    sync.Mutex
	cache map[string]cachedRoute
}

type cachedRoute struct {
	origin, dest, callsign string
	expiry                 time.Time
	found                  bool
}

func NewRouteLookup(clientID, clientSecret string) *RouteLookup {
	return &RouteLookup{
		tm:    &tokenManager{id: clientID, secret: clientSecret, hc: &http.Client{Timeout: 15 * time.Second}},
		hc:    &http.Client{Timeout: 30 * time.Second},
		cache: make(map[string]cachedRoute),
	}
}

// Route devuelve {origin, destination, callsign} del vuelo más reciente del ICAO24.
// found=false si OpenSky no tiene vuelo registrado en las últimas ~26h.
func (r *RouteLookup) Route(ctx context.Context, icao24 string) (map[string]string, bool, error) {
	icao24 = strings.ToLower(strings.TrimSpace(icao24))
	r.mu.Lock()
	if c, ok := r.cache[icao24]; ok && time.Now().Before(c.expiry) {
		r.mu.Unlock()
		if !c.found {
			return nil, false, nil
		}
		return map[string]string{"origin": c.origin, "destination": c.dest, "callsign": c.callsign}, true, nil
	}
	r.mu.Unlock()

	end := time.Now().Unix()
	begin := end - 26*3600 // ~26h atrás cubre el vuelo actual
	u := fmt.Sprintf("%s?icao24=%s&begin=%d&end=%d", flightsURL, url.QueryEscape(icao24), begin, end)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, false, err
	}
	if tok, _ := r.tm.get(ctx); tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	resp, err := r.hc.Do(req)
	if err != nil {
		return nil, false, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return nil, false, nil
	}
	if resp.StatusCode != http.StatusOK {
		return nil, false, fmt.Errorf("flights HTTP %d", resp.StatusCode)
	}
	var flights []struct {
		FirstSeen int64  `json:"firstSeen"`
		Departure string `json:"estDepartureAirport"`
		Arrival   string `json:"estArrivalAirport"`
		Callsign  string `json:"callsign"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&flights); err != nil {
		return nil, false, err
	}
	var c cachedRoute
	if len(flights) > 0 {
		latest := flights[0]
		for _, f := range flights {
			if f.FirstSeen > latest.FirstSeen {
				latest = f
			}
		}
		c = cachedRoute{origin: latest.Departure, dest: latest.Arrival,
			callsign: strings.TrimSpace(latest.Callsign), found: true}
	}
	c.expiry = time.Now().Add(6 * time.Hour)
	r.mu.Lock()
	r.cache[icao24] = c
	r.mu.Unlock()
	if !c.found {
		return nil, false, nil
	}
	return map[string]string{"origin": c.origin, "destination": c.dest, "callsign": c.callsign}, true, nil
}

// tokenManager implementa el flujo OAuth2 client_credentials.
type tokenManager struct {
	mu       sync.Mutex
	id       string
	secret   string
	token    string
	expiry   time.Time
	authDead bool // credenciales rechazadas — no reintentar
	hc       *http.Client
}

func (tm *tokenManager) get(ctx context.Context) (string, error) {
	tm.mu.Lock()
	defer tm.mu.Unlock()
	if tm.token != "" && time.Now().Before(tm.expiry) {
		return tm.token, nil
	}
	if tm.id == "" || tm.authDead {
		return "", nil // modo anónimo
	}
	form := url.Values{
		"grant_type":    {"client_credentials"},
		"client_id":     {tm.id},
		"client_secret": {tm.secret},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, tokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := tm.hc.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusBadRequest {
		// credenciales inválidas — no reintentar cada ciclo: degrada a anónimo.
		tm.authDead = true
		log.Printf("[opensky] OAuth rechazado (%d) — continúa en modo anónimo", resp.StatusCode)
		return "", nil
	}
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("token HTTP %d", resp.StatusCode)
	}
	var out struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return "", err
	}
	tm.token = out.AccessToken
	tm.expiry = time.Now().Add(time.Duration(out.ExpiresIn-30) * time.Second)
	return tm.token, nil
}

// BBox geográfica: lamin,lomin,lamax,lomax.
type BBox struct {
	Lamin, Lomin, Lamax, Lomax float64
	Set                        bool
}

// Poller consulta el REST API de OpenSky.
type Poller struct {
	tm       *tokenManager
	bbox     BBox
	interval time.Duration
	hc       *http.Client
}

func New(clientID, clientSecret string, bbox BBox, interval time.Duration) *Poller {
	if interval < 10*time.Second {
		interval = 10 * time.Second
	}
	return &Poller{
		tm:       &tokenManager{id: clientID, secret: clientSecret, hc: &http.Client{Timeout: 15 * time.Second}},
		bbox:     bbox,
		interval: interval,
		hc:       &http.Client{Timeout: 30 * time.Second},
	}
}

func (p *Poller) Name() string { return "opensky" }

// errRateLimited marca respuestas HTTP 429 para backoff adaptativo.
var errRateLimited = fmt.Errorf("rate limited (HTTP 429)")

func (p *Poller) Run(ctx context.Context, sink ingest.Sink) error {
	mode := "anónimo"
	if p.tm.id != "" {
		mode = "oauth2"
	}
	log.Printf("[opensky] polling cada %s (modo %s)", p.interval, mode)
	wait := p.interval
	for {
		err := p.fetch(ctx, sink)
		if err != nil {
			if errors.Is(err, errRateLimited) {
				wait *= 2
				if wait > 10*time.Minute {
					wait = 10 * time.Minute
				}
				log.Printf("[opensky] %v — backoff %s", err, wait)
			} else {
				log.Printf("[opensky] %v", err)
			}
		} else {
			wait = p.interval
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(wait):
		}
	}
}

func (p *Poller) fetch(ctx context.Context, sink ingest.Sink) error {
	u := statesURL
	if p.bbox.Set {
		u += fmt.Sprintf("?lamin=%g&lomin=%g&lamax=%g&lomax=%g",
			p.bbox.Lamin, p.bbox.Lomin, p.bbox.Lamax, p.bbox.Lomax)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return err
	}
	if tok, err := p.tm.get(ctx); err != nil {
		return fmt.Errorf("oauth: %w", err)
	} else if tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	resp, err := p.hc.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusTooManyRequests {
		return errRateLimited
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var body struct {
		Time   int64   `json:"time"`
		States [][]any `json:"states"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		return err
	}
	now := time.Now().UTC()
	n := 0
	for _, s := range body.States {
		if len(s) < 17 {
			continue
		}
		icao, _ := s[0].(string)
		lon, okLon := s[5].(float64)
		lat, okLat := s[6].(float64)
		if icao == "" || !okLon || !okLat {
			continue
		}
		callsign, _ := s[1].(string)
		country, _ := s[2].(string)
		alt, _ := s[7].(float64) // baro_altitude ya viene en metros
		onGround, _ := s[8].(bool)
		vel, _ := s[9].(float64)
		track, _ := s[10].(float64)
		squawk, _ := s[14].(string)
		sink.Track(&model.Track{
			ID:        "icao:" + strings.ToLower(icao),
			Source:    "opensky",
			Kind:      model.KindAircraft,
			Callsign:  strings.TrimSpace(callsign),
			Lat:       lat,
			Lon:       lon,
			AltM:      alt,
			Heading:   track,
			SpeedMS:   vel,
			OnGround:  onGround,
			Meta:      map[string]any{"country": country, "squawk": squawk},
			UpdatedAt: now,
		})
		n++
	}
	log.Printf("[opensky] %d vectores de estado", n)
	return nil
}
