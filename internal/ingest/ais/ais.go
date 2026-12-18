package ais

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"strconv"
	"strings"
	"time"

	"github.com/gorilla/websocket"

	"ojo/internal/ingest"
	"ojo/internal/model"
)

const streamURL = "wss://stream.aisstream.io/v0/stream"
const knotsToMS = 0.514444

// BBox pares de esquinas [lat,lon]: [[lat1,lon1],[lat2,lon2]].
type BBox [2][2]float64

// ParseBoxes parsea "lat1,lon1|lat2,lon2;lat1,lon1|lat2,lon2" (separador ; entre cajas).
func ParseBoxes(s string) ([]BBox, error) {
	var boxes []BBox
	for _, part := range strings.Split(s, ";") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		corners := strings.Split(part, "|")
		if len(corners) != 2 {
			return nil, fmt.Errorf("bbox inválido %q (esperado lat,lon|lat,lon)", part)
		}
		var b BBox
		for i, c := range corners {
			ll := strings.Split(c, ",")
			if len(ll) != 2 {
				return nil, fmt.Errorf("esquina inválida %q", c)
			}
			lat, err1 := strconv.ParseFloat(strings.TrimSpace(ll[0]), 64)
			lon, err2 := strconv.ParseFloat(strings.TrimSpace(ll[1]), 64)
			if err1 != nil || err2 != nil {
				return nil, fmt.Errorf("coordenada inválida %q", c)
			}
			b[i] = [2]float64{lat, lon}
		}
		boxes = append(boxes, b)
	}
	return boxes, nil
}

type envelope struct {
	MessageType string `json:"MessageType"`
	Meta        struct {
		MMSI     int64   `json:"MMSI"`
		ShipName string  `json:"ShipName"`
		Lat      float64 `json:"latitude"`
		Lon      float64 `json:"longitude"`
		TimeUTC  string  `json:"time_utc"`
	} `json:"MetaData"`
	Message json.RawMessage `json:"Message"`
}

type positionReport struct {
	UserID      int64   `json:"UserID"`
	Latitude    float64 `json:"Latitude"`
	Longitude   float64 `json:"Longitude"`
	Sog         float64 `json:"Sog"`
	Cog         float64 `json:"Cog"`
	TrueHeading int64   `json:"TrueHeading"`
	NavStatus   int64   `json:"NavigationalStatus"`
	Rot         float64 `json:"RateOfTurn"`
	// ExtendedClassB (msg 19) trae el estático embebido en el reporte
	Name      string `json:"Name"`
	ShipType  int64  `json:"ShipType"`
	Dimension struct {
		A, B, C, D int64
	} `json:"Dimension"`
}

type shipStaticData struct {
	UserID      int64   `json:"UserID"`
	ImoNumber   int64   `json:"ImoNumber"`
	CallSign    string  `json:"CallSign"`
	Name        string  `json:"Name"`
	Type        int64   `json:"Type"`
	Destination string  `json:"Destination"`
	Draught     float64 `json:"MaximumStaticDraught"`
	Dimension   struct {
		A, B, C, D int64
	} `json:"Dimension"`
	Eta struct {
		Month, Day, Hour, Minute int64
	} `json:"Eta"`
}

// staticDataReport = msg 24 (estático clase B): llega en 2 partes —
// ReportA (nombre) y ReportB (tipo/indicativo/dims), mensajes separados.
type staticDataReport struct {
	UserID  int64 `json:"UserID"`
	ReportA struct {
		Valid bool   `json:"Valid"`
		Name  string `json:"Name"`
	} `json:"ReportA"`
	ReportB struct {
		Valid     bool   `json:"Valid"`
		ShipType  int64  `json:"ShipType"`
		CallSign  string `json:"CallSign"`
		Dimension struct {
			A, B, C, D int64
		} `json:"Dimension"`
	} `json:"ReportB"`
}

// Stream consume el WebSocket de aisstream.io.
type Stream struct {
	apiKey string
	boxes  []BBox
}

func New(apiKey string, boxes []BBox) *Stream {
	return &Stream{apiKey: apiKey, boxes: boxes}
}

func (s *Stream) Name() string { return "ais" }

func (s *Stream) Run(ctx context.Context, sink ingest.Sink) error {
	backoff := time.Second
	for {
		err := s.session(ctx, sink)
		if ctx.Err() != nil {
			return nil
		}
		log.Printf("[ais] sesión terminada (%v); reconectando en %s", err, backoff)
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(backoff):
		}
		if backoff < 30*time.Second {
			backoff *= 2
		}
	}
}

func (s *Stream) session(ctx context.Context, sink ingest.Sink) error {
	conn, _, err := websocket.DefaultDialer.DialContext(ctx, streamURL, nil)
	if err != nil {
		return err
	}
	defer conn.Close()

	sub := map[string]any{
		"APIKey":             s.apiKey,
		"BoundingBoxes":      s.boxes,
		"FilterMessageTypes": []string{"PositionReport", "ShipStaticData", "ExtendedClassBPositionReport", "StandardClassBPositionReport", "StaticDataReport"},
	}
	if err := conn.WriteJSON(sub); err != nil {
		return fmt.Errorf("subscribe: %w", err)
	}
	log.Printf("[ais] suscrito (%d bboxes)", len(s.boxes))

	go func() {
		<-ctx.Done()
		conn.Close()
	}()

	conn.SetReadLimit(1 << 20)
	for {
		_, data, err := conn.ReadMessage()
		if err != nil {
			return err
		}
		var env envelope
		if json.Unmarshal(data, &env) != nil {
			continue
		}
		s.handle(&env, sink)
	}
}

// inner extrae el payload del mensaje: aisstream lo envía anidado
// {"<MessageType>": {...}} — el struct sale todo en cero si se
// deserializa directo (bug: buques con rumbo/velocidad/tipo en 0).
// Fallback a formato plano por si el proveedor cambia.
func inner(env *envelope, out any) error {
	var m map[string]json.RawMessage
	if err := json.Unmarshal(env.Message, &m); err != nil {
		return err
	}
	if raw, ok := m[env.MessageType]; ok {
		return json.Unmarshal(raw, out)
	}
	return json.Unmarshal(env.Message, out)
}

func (s *Stream) handle(env *envelope, sink ingest.Sink) {
	now := time.Now().UTC()
	switch env.MessageType {
	case "PositionReport", "StandardClassBPositionReport", "ExtendedClassBPositionReport":
		var pr positionReport
		if inner(env, &pr) != nil {
			return
		}
		mmsi := env.Meta.MMSI
		if mmsi == 0 {
			mmsi = pr.UserID
		}
		lat, lon := pr.Latitude, pr.Longitude
		if lat == 0 || lon == 0 {
			lat, lon = env.Meta.Lat, env.Meta.Lon
		}
		if lat == 0 && lon == 0 {
			return
		}
		// Orientación = COG (curso sobre el fondo): el icono apunta hacia
		// donde SE MUEVE el barco, no hacia donde mira la proa. Con
		// TrueHeading un buque atracando/crabbing parecía retroceder.
		// Proa se conserva en meta.hdg_true para la ficha.
		heading := pr.Cog
		if !(heading >= 0 && heading < 360) &&
			pr.TrueHeading >= 0 && pr.TrueHeading < 360 {
			heading = float64(pr.TrueHeading)
		}
		meta := map[string]any{}
		// NavStatus solo existe en clase A — msg 18/19 no lo traen y un
		// 0 artificial diría "en navegación" falsamente.
		if env.MessageType == "PositionReport" {
			meta["navStatus"] = pr.NavStatus
		}
		// ROT: -128 = sin dato AIS; el resto es °/min real.
		if pr.Rot > -127 {
			meta["rot"] = pr.Rot
		}
		if pr.TrueHeading >= 0 && pr.TrueHeading < 360 {
			meta["hdg_true"] = pr.TrueHeading
		}
		// clase B extendido: estático embebido (solo claves con dato —
		// un 0 pisaría el valor bueno ya fusionado en el store)
		if pr.ShipType > 0 {
			meta["shipType"] = pr.ShipType
		}
		if nm := strings.TrimSpace(pr.Name); nm != "" {
			meta["name"] = nm
		}
		if l, w := pr.Dimension.A+pr.Dimension.B, pr.Dimension.C+pr.Dimension.D; l > 0 && w > 0 {
			meta["dimensions"] = fmt.Sprintf("%dx%d", l, w)
		}
		if c := MIDCountry(mmsi); c != "" {
			meta["country"] = c
		}
		sink.Track(&model.Track{
			ID:        fmt.Sprintf("ais:%d", mmsi),
			Source:    "ais",
			Kind:      model.KindVessel,
			Callsign:  strings.TrimSpace(env.Meta.ShipName),
			Lat:       lat,
			Lon:       lon,
			Heading:   heading,
			SpeedMS:   pr.Sog * knotsToMS,
			Meta:      meta,
			UpdatedAt: now,
		})
	case "ShipStaticData":
		var sd shipStaticData
		if inner(env, &sd) != nil {
			return
		}
		mmsi := env.Meta.MMSI
		if mmsi == 0 {
			mmsi = sd.UserID
		}
		sdMeta := map[string]any{}
		if c := MIDCountry(mmsi); c != "" {
			sdMeta["country"] = c
		}
		sdMeta["imo"] = sd.ImoNumber
		sdMeta["name"] = strings.TrimSpace(sd.Name)
		sdMeta["callsign"] = strings.TrimSpace(sd.CallSign)
		sdMeta["shipType"] = sd.Type
		sdMeta["destination"] = strings.TrimSpace(sd.Destination)
		if sd.Draught > 0 {
			sdMeta["draught"] = sd.Draught
		}
		sdMeta["dimensions"] = fmt.Sprintf("%dx%d", sd.Dimension.A+sd.Dimension.B, sd.Dimension.C+sd.Dimension.D)
		// ETA AIS: month=0/day=0 = "no disponible" — no mostrar basura
		if sd.Eta.Month > 0 && sd.Eta.Day > 0 {
			sdMeta["eta"] = fmt.Sprintf("%02d-%02d %02d:%02d", sd.Eta.Month, sd.Eta.Day, sd.Eta.Hour, sd.Eta.Minute)
		}
		sink.Meta(fmt.Sprintf("ais:%d", mmsi), sdMeta)
	case "StaticDataReport": // msg 24 — estático clase B en 2 partes
		var sr staticDataReport
		if inner(env, &sr) != nil {
			return
		}
		mmsi := env.Meta.MMSI
		if mmsi == 0 {
			mmsi = sr.UserID
		}
		srMeta := map[string]any{}
		if c := MIDCountry(mmsi); c != "" {
			srMeta["country"] = c
		}
		if nm := strings.TrimSpace(sr.ReportA.Name); nm != "" {
			srMeta["name"] = nm
		}
		if cs := strings.TrimSpace(sr.ReportB.CallSign); cs != "" {
			srMeta["callsign"] = cs
		}
		if sr.ReportB.ShipType > 0 {
			srMeta["shipType"] = sr.ReportB.ShipType
		}
		if l, w := sr.ReportB.Dimension.A+sr.ReportB.Dimension.B,
			sr.ReportB.Dimension.C+sr.ReportB.Dimension.D; l > 0 && w > 0 {
			srMeta["dimensions"] = fmt.Sprintf("%dx%d", l, w)
		}
		if len(srMeta) > 0 {
			sink.Meta(fmt.Sprintf("ais:%d", mmsi), srMeta)
		}
	}
}
