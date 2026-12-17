package model

import "time"

// Kind clasifica la entidad rastreada.
type Kind string

const (
	KindAircraft Kind = "aircraft"
	KindVessel   Kind = "vessel"
	KindEvent    Kind = "event"   // incidentes de tráfico/alertas (no se mueven)
	KindQuake    Kind = "quake"   // sismos USGS
	KindVolcano  Kind = "volcano" // volcanes en alerta USGS
	KindNews     Kind = "news"    // eventos geolocalizados GDELT
	KindSatellite Kind = "satellite" // satélites CelesTrak (SGP4 local)
	KindThreat    Kind = "threat"    // IOC malicioso geolocalizado (C2, malware, scanner)
	KindAttack    Kind = "attack"    // conexión/logon hostil detectado en el host local
)

// LiveTTL es cuánto tiempo un track se considera "vivo" sin actualización.
// Aeronaves/barcos mueren en 3min sin señal; eventos estáticos (quake,
// volcano, news) se re-publican a intervalos largos → TTL mayor.
func LiveTTL(k Kind) time.Duration {
	switch k {
	case KindQuake, KindVolcano, KindNews:
		return 26 * time.Hour
	case KindThreat:
		return 3 * time.Hour // IOCs se republican cada ciclo (~45min)
	case KindAttack:
		return 30 * time.Minute
	case KindEvent:
		return 45 * time.Minute
	default:
		// 6min: el ciclo de polling ADS-B tarda ~150s con 60+ puntos —
		// con 3min los aviones expiraban antes de la siguiente pasada.
		return 6 * time.Minute
	}
}

// Fresh reporta si el track sigue vivo según su TTL.
func (t *Track) Fresh(now time.Time) bool {
	return now.Sub(t.UpdatedAt) <= LiveTTL(t.Kind)
}

// Track es el vector de estado normalizado de cualquier entidad en movimiento.
type Track struct {
	ID        string         `json:"id"` // "adsb:abc123", "ais:367123456", ...
	Source    string         `json:"source"`
	Kind      Kind           `json:"kind"`
	Callsign  string         `json:"callsign,omitempty"`
	Lat       float64        `json:"lat"`
	Lon       float64        `json:"lon"`
	AltM      float64        `json:"alt_m"`
	Heading   float64        `json:"heading_deg"`
	SpeedMS   float64        `json:"speed_ms"`
	OnGround  bool           `json:"on_ground"`
	Meta      map[string]any `json:"meta,omitempty"`
	UpdatedAt time.Time      `json:"updated_at"`
}

// Camera es cualquier fuente de video/imagen geolocalizada.
type Camera struct {
	ID        string         `json:"id"` // "cam:nycdot-<uuid>", "cam:windy-<id>", ...
	Source    string         `json:"source"`
	Name      string         `json:"name"`
	Lat       float64        `json:"lat"`
	Lon       float64        `json:"lon"`
	ImageURL  string         `json:"image_url,omitempty"`  // snapshot JPEG refrescado
	StreamURL string         `json:"stream_url,omitempty"` // HLS/player embebible
	Meta      map[string]any `json:"meta,omitempty"`
	UpdatedAt time.Time      `json:"updated_at"`
}

// TrackPoint es un punto del rastro histórico.
type TrackPoint struct {
	TS      time.Time `json:"ts"`
	Lat     float64   `json:"lat"`
	Lon     float64   `json:"lon"`
	AltM    float64   `json:"alt_m"`
	Heading float64   `json:"heading_deg"`
	SpeedMS float64   `json:"speed_ms"`
}

// Event es la unidad que viaja por el hub y el WebSocket.
type Event struct {
	Type string `json:"type"` // snapshot | track | track-remove | cameras | geofence | status
	Data any    `json:"data"`
}

// GeofenceHit describe una entrada/salida de track en el radio de una cámara.
type GeofenceHit struct {
	Action string   `json:"action"` // "enter" | "leave"
	Track  *Track   `json:"track"`
	Camera *Camera  `json:"camera"`
	DistM  float64  `json:"dist_m"`
}

func (t *Track) GeoJSON() map[string]any {
	return map[string]any{
		"type": "Feature",
		"geometry": map[string]any{
			"type":        "Point",
			"coordinates": []float64{t.Lon, t.Lat, t.AltM},
		},
		"properties": t,
	}
}

func (c *Camera) GeoJSON() map[string]any {
	return map[string]any{
		"type": "Feature",
		"geometry": map[string]any{
			"type":        "Point",
			"coordinates": []float64{c.Lon, c.Lat},
		},
		"properties": c,
	}
}

func FeatureCollection(features []map[string]any) map[string]any {
	if features == nil {
		features = []map[string]any{}
	}
	return map[string]any{"type": "FeatureCollection", "features": features}
}
