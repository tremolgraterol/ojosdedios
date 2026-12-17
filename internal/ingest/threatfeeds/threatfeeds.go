// Package threatfeeds ingiere indicadores de compromiso públicos (abuse.ch,
// blocklist.de) y los geolocaliza para pintar el mapa de amenazas global.
// Todas las fuentes son keyless. Solo lectura de feeds — nada ofensivo.
package threatfeeds

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"ojo/internal/geoip"
	"ojo/internal/ingest"
	"ojo/internal/model"
)

var hc = &http.Client{Timeout: 30 * time.Second}

// ioc es un indicador con metadatos antes de geolocalizar.
type ioc struct {
	IP      string
	Feed    string // feodo | threatfox | blocklist
	Kind    string // c2 | malware_host | scanner
	Malware string
	Port    int
	Info    string
}

// Poller corre el ciclo fetch → dedupe → geoIP → sink.
type Poller struct {
	interval     time.Duration
	geo          *geoip.Resolver
	maxIOC       int
	abuseipdbKey string
}

func New(interval time.Duration, maxIOC int, geo *geoip.Resolver, abuseipdbKey string) *Poller {
	if interval < 5*time.Minute {
		interval = 5 * time.Minute
	}
	if maxIOC <= 0 {
		maxIOC = 800
	}
	return &Poller{interval: interval, geo: geo, maxIOC: maxIOC, abuseipdbKey: abuseipdbKey}
}

func (p *Poller) Name() string { return "threatfeeds" }

func (p *Poller) Run(ctx context.Context, sink ingest.Sink) error {
	log.Printf("[threatfeeds] polling cada %s (máx %d IOCs)", p.interval, p.maxIOC)
	for {
		p.cycle(ctx, sink)
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(p.interval):
		}
	}
}

func (p *Poller) cycle(ctx context.Context, sink ingest.Sink) {
	var all []ioc
	fetchers := map[string]func(context.Context) ([]ioc, error){
		"feodo":     fetchFeodo,
		"threatfox": fetchThreatFox,
		"blocklist": fetchBlocklist,
	}
	if p.abuseipdbKey != "" {
		fetchers["abuseipdb"] = func(ctx context.Context) ([]ioc, error) {
			return fetchAbuseIPDB(ctx, p.abuseipdbKey)
		}
	}
	for name, f := range fetchers {
		items, err := f(ctx)
		if err != nil {
			log.Printf("[threatfeeds] %s: %v", name, err)
			continue
		}
		all = append(all, items...)
	}
	if len(all) == 0 {
		return
	}

	// dedupe por IP conservando el IOC más informativo (c2 > malware > scanner)
	byIP := make(map[string]*ioc, len(all))
	for i := range all {
		cur := byIP[all[i].IP]
		if cur == nil || rank(all[i].Kind) > rank(cur.Kind) {
			cp := all[i]
			byIP[all[i].IP] = &cp
		}
	}
	uniq := make([]ioc, 0, len(byIP))
	for _, v := range byIP {
		uniq = append(uniq, *v)
	}
	if len(uniq) > p.maxIOC {
		uniq = uniq[:p.maxIOC]
	}

	ips := make([]string, len(uniq))
	for i := range uniq {
		ips[i] = uniq[i].IP
	}
	geo := p.geo.Resolve(ctx, ips)

	now := time.Now().UTC()
	n := 0
	for _, io := range uniq {
		g, ok := geo[io.IP]
		if !ok {
			continue
		}
		sink.Track(&model.Track{
			ID:     "ti:" + io.IP,
			Source: "threatintel",
			Kind:   model.KindThreat,
			Lat:    g.Lat, Lon: g.Lon,
			Meta: map[string]any{
				"ip":      io.IP,
				"feed":    io.Feed,
				"tiKind":  io.Kind,
				"malware": io.Malware,
				"port":    io.Port,
				"isp":     g.ISP,
				"city":    g.City,
				"country": g.Country,
				"info":    io.Info,
			},
			UpdatedAt: now,
		})
		n++
	}
	log.Printf("[threatfeeds] %d IOCs geolocalizados (de %d crudos)", n, len(all))
}

func rank(kind string) int {
	switch kind {
	case "c2":
		return 3
	case "malware_host":
		return 2
	default:
		return 1
	}
}

func get(ctx context.Context, url string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "ojo-de-dios/0.3 (research/educational)")
	resp, err := hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, 16<<20))
}

// ---- Feodo Tracker (abuse.ch): IPs de C2 de botnets ----
func fetchFeodo(ctx context.Context) ([]ioc, error) {
	body, err := get(ctx, "https://feodotracker.abuse.ch/downloads/ipblocklist.json")
	if err != nil {
		return nil, err
	}
	var rows []struct {
		IP       string `json:"ip_address"`
		Port     int    `json:"port"`
		Status   string `json:"status"`
		Malware  string `json:"malware"`
		LastSeen string `json:"last_seen"`
	}
	if err := json.Unmarshal(body, &rows); err != nil {
		return nil, err
	}
	out := make([]ioc, 0, len(rows))
	for _, r := range rows {
		if r.Status != "online" {
			continue
		}
		out = append(out, ioc{
			IP: r.IP, Feed: "feodo", Kind: "c2",
			Malware: r.Malware, Port: r.Port, Info: "botnet C2 online " + r.LastSeen,
		})
	}
	return out, nil
}

// ---- ThreatFox (abuse.ch): IOCs recientes tipo ip:port ----
func fetchThreatFox(ctx context.Context) ([]ioc, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		"https://threatfox-api.abuse.ch/api/v1/",
		bytes.NewReader([]byte(`{"query":"get_iocs","days":1}`)))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var res struct {
		Data []struct {
			IOC      string `json:"ioc"`
			Type     string `json:"ioc_type"`
			Malware  string `json:"malware_printable"`
			Threat   string `json:"threat_type"`
			Reporter string `json:"reporter"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&res); err != nil {
		return nil, err
	}
	out := make([]ioc, 0, len(res.Data))
	for _, d := range res.Data {
		if d.Type != "ip:port" {
			continue
		}
		ip, port, _ := strings.Cut(d.IOC, ":")
		p := 0
		fmt.Sscanf(port, "%d", &p)
		out = append(out, ioc{
			IP: strings.TrimSpace(ip), Feed: "threatfox", Kind: "malware_host",
			Malware: d.Malware, Port: p, Info: d.Threat,
		})
	}
	return out, nil
}

// ---- Blocklist.de: IPs que atacan servidores (ssh/mail/apache bruteforce) ----
func fetchBlocklist(ctx context.Context) ([]ioc, error) {
	body, err := get(ctx, "https://lists.blocklist.de/lists/strongips.txt")
	if err != nil {
		return nil, err
	}
	var out []ioc
	sc := bufio.NewScanner(bytes.NewReader(body))
	for sc.Scan() && len(out) < 800 {
		ip := strings.TrimSpace(sc.Text())
		if ip == "" || strings.HasPrefix(ip, "#") {
			continue
		}
		out = append(out, ioc{
			IP: ip, Feed: "blocklist", Kind: "scanner",
			Info: "bruteforce/scan detectado por honeypots",
		})
	}
	return out, sc.Err()
}

// ---- AbuseIPDB blacklist: IPs más reportadas (necesita key gratis) ----
func fetchAbuseIPDB(ctx context.Context, key string) ([]ioc, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		"https://api.abuseipdb.com/api/v2/blacklist?confidenceMinimum=90&limit=1000", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Key", key)
	req.Header.Set("Accept", "application/json")
	resp, err := hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var res struct {
		Data []struct {
			IP         string `json:"ipAddress"`
			Confidence int    `json:"abuseConfidenceScore"`
			Country    string `json:"countryCode"`
			LastReport string `json:"lastReportedAt"`
		} `json:"data"`
		Meta struct {
			Error string `json:"error"`
		}
	}
	if err := json.NewDecoder(resp.Body).Decode(&res); err != nil {
		return nil, err
	}
	out := make([]ioc, 0, len(res.Data))
	for _, d := range res.Data {
		out = append(out, ioc{
			IP: d.IP, Feed: "abuseipdb", Kind: "scanner",
			Info: fmt.Sprintf("confidence %d%% — reportado %s", d.Confidence, d.LastReport),
		})
	}
	return out, nil
}
