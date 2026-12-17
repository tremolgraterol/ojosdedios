package hub

import (
	"sync"

	"ojo/internal/model"
)

// Hub distribuye eventos a suscriptores dinámicos (clientes WebSocket).
type Hub struct {
	mu   sync.RWMutex
	subs map[chan model.Event]struct{}
}

func New() *Hub {
	return &Hub{subs: make(map[chan model.Event]struct{})}
}

// Subscribe devuelve un canal con buffer y una función de cancelación.
func (h *Hub) Subscribe() (<-chan model.Event, func()) {
	ch := make(chan model.Event, 256)
	h.mu.Lock()
	h.subs[ch] = struct{}{}
	h.mu.Unlock()
	return ch, func() {
		h.mu.Lock()
		if _, ok := h.subs[ch]; ok {
			delete(h.subs, ch)
			close(ch)
		}
		h.mu.Unlock()
	}
}

// Publish envía el evento a todos los suscriptores sin bloquear;
// si un cliente va lento se le descartan eventos.
func (h *Hub) Publish(ev model.Event) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	for ch := range h.subs {
		select {
		case ch <- ev:
		default:
		}
	}
}

func (h *Hub) Subscribers() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.subs)
}
