// Package hostwatch convierte la máquina local en un sensor: detecta
// conexiones entrantes sospechosas (netstat) e intentos de login fallidos
// (evento 4625 de Windows), geolocaliza el origen y emite tracks "attack"
// cuyo meta lleva el target (nuestra IP pública) para dibujar el arco.
package hostwatch

import (
	"context"
	"log"
	"net"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"ojo/internal/geoip"
	"ojo/internal/ingest"
	"ojo/internal/model"
)

// Puertos típicamente atacados — inbound a estos = sospechoso.
var watchPorts = map[int]string{
	21: "ftp", 22: "ssh", 23: "telnet", 25: "smtp", 110: "pop3",
	135: "msrpc", 139: "netbios", 143: "imap", 443: "https", 445: "smb",
	1433: "mssql", 3306: "mysql", 3389: "rdp", 5432: "postgres",
	5900: "vnc", 6379: "redis", 8080: "http-alt", 27017: "mongo",
}

// attacker acumula evidencia por IP remota.
type attacker struct {
	ip     string
	ports  map[string]bool // "rdp:3389", "logon_fail"
	hits   int
	lastTs time.Time
}

type Watcher struct {
	interval time.Duration
	geo      *geoip.Resolver
	homeLat  float64
	homeLon  float64
	homeIP   string
	seen     map[string]*attacker // ip -> acumulado
	seenEvt  map[string]bool      // dedupe de eventos 4625 por registro
}

// New recibe la geo propia (de geoip.SelfGeo) y el resolvedor compartido.
func New(interval time.Duration, homeLat, homeLon float64, homeIP string, geo *geoip.Resolver) *Watcher {
	if interval < 10*time.Second {
		interval = 10 * time.Second
	}
	return &Watcher{
		interval: interval,
		geo:      geo,
		homeLat:  homeLat, homeLon: homeLon, homeIP: homeIP,
		seen:    make(map[string]*attacker),
		seenEvt: make(map[string]bool),
	}
}

func (w *Watcher) Name() string { return "hostwatch" }

func (w *Watcher) Run(ctx context.Context, sink ingest.Sink) error {
	log.Printf("[hostwatch] vigilando host cada %s — home %s (%.3f,%.3f)",
		w.interval, w.homeIP, w.homeLat, w.homeLon)
	for {
		w.cycle(ctx, sink)
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(w.interval):
		}
	}
}

func (w *Watcher) cycle(ctx context.Context, sink ingest.Sink) {
	w.scanNetstat()
	w.scanFailedLogons(ctx)

	// poda: IPs sin actividad hace >30min dejan de emitirse (el TTL las limpia)
	cut := time.Now().Add(-30 * time.Minute)
	for ip, a := range w.seen {
		if a.lastTs.Before(cut) {
			delete(w.seen, ip)
		}
	}

	// geolocalizar nuevas + re-emitir activas
	ips := make([]string, 0, len(w.seen))
	for ip := range w.seen {
		ips = append(ips, ip)
	}
	if len(ips) == 0 {
		return
	}
	geo := w.geo.Resolve(ctx, ips)
	now := time.Now().UTC()
	n := 0
	for ip, a := range w.seen {
		g, ok := geo[ip]
		if !ok || (g.Lat == 0 && g.Lon == 0) {
			continue
		}
		var via []string
		for p := range a.ports {
			via = append(via, p)
		}
		sink.Track(&model.Track{
			ID: "atk:" + ip, Source: "hostwatch", Kind: model.KindAttack,
			Lat: g.Lat, Lon: g.Lon,
			Meta: map[string]any{
				"ip":      ip,
				"hits":    a.hits,
				"via":     strings.Join(via, ","),
				"isp":     g.ISP,
				"city":    g.City,
				"country": g.Country,
				"dst_lat": w.homeLat,
				"dst_lon": w.homeLon,
				"dst_ip":  w.homeIP,
			},
			UpdatedAt: now,
		})
		n++
	}
	if n > 0 {
		log.Printf("[hostwatch] %d atacantes activos", n)
	}
}

// scanNetstat: inbound a puertos vigilados con IP remota pública.
func (w *Watcher) scanNetstat() {
	out, err := exec.Command("netstat", "-n", "-p", "tcp").Output()
	if err != nil {
		return
	}
	for _, line := range strings.Split(string(out), "\n") {
		f := strings.Fields(line)
		// TCP  local  remote  STATE
		if len(f) != 4 || f[0] != "TCP" {
			continue
		}
		state := f[3]
		if state != "ESTABLISHED" && state != "SYN_RECEIVED" && state != "TIME_WAIT" {
			continue
		}
		_, lport, lok := splitHostPort(f[1])
		rip, _, rok := splitHostPort(f[2])
		if !lok || !rok {
			continue
		}
		svc, watched := watchPorts[lport]
		if !watched && state != "SYN_RECEIVED" {
			continue // inbound a puerto común no listado = ignorar
		}
		ip := net.ParseIP(rip)
		if ip == nil || ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() {
			continue
		}
		if !watched {
			svc = "scan"
		}
		w.hit(rip, svc+":"+strconv.Itoa(lport))
	}
}

// scanFailedLogons: evento 4625 (login fallido) — RDP/SMB brute-force real.
func (w *Watcher) scanFailedLogons(ctx context.Context) {
	// wevtutil no requiere admin si el usuario está en "Event Log Readers";
	// si falla (sin permiso) simplemente no hay señal de logon.
	out, err := exec.CommandContext(ctx, "wevtutil", "qe", "Security",
		"/q:*[System[(EventID=4625)]]", "/f:text", "/c:40", "/rd:true").Output()
	if err != nil {
		return
	}
	reIP := regexp.MustCompile(`Source Network Address:\s*([0-9a-fA-F:.\-]+)`)
	reTS := regexp.MustCompile(`Date:\s*(\S+\s+\S+)`)
	var curIP string
	var curTS string
	flush := func() {
		if curIP == "" || curIP == "-" {
			return
		}
		key := curIP + "|" + curTS
		if w.seenEvt[key] {
			return // ya contado
		}
		w.seenEvt[key] = true
		ip := net.ParseIP(curIP)
		if ip == nil || ip.IsPrivate() || ip.IsLoopback() {
			return
		}
		w.hit(curIP, "logon_fail")
	}
	for _, line := range strings.Split(string(out), "\n") {
		if m := reTS.FindStringSubmatch(line); m != nil {
			flush()
			curIP, curTS = "", m[1]
		}
		if m := reIP.FindStringSubmatch(line); m != nil {
			curIP = strings.TrimSpace(m[1])
		}
	}
	flush()
}

func (w *Watcher) hit(ip, via string) {
	a, ok := w.seen[ip]
	if !ok {
		a = &attacker{ip: ip, ports: map[string]bool{}}
		w.seen[ip] = a
	}
	a.ports[via] = true
	a.hits++
	a.lastTs = time.Now()
}

// splitHostPort parte "host:puerto" de la salida de netstat Windows
// ("192.168.1.5:3389" o "[::1]:443").
func splitHostPort(s string) (host string, port int, ok bool) {
	i := strings.LastIndex(s, ":")
	if i < 0 {
		return "", 0, false
	}
	p, err := strconv.Atoi(s[i+1:])
	if err != nil {
		return "", 0, false
	}
	host = strings.Trim(strings.TrimSpace(s[:i]), "[]")
	return host, p, true
}
