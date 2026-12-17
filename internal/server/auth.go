package server

// auth.go — sesiones ligeras con cookie HMAC para features premium
// (filtros avanzados, replay histórico, capa METEO). El visor público
// sigue abierto: auth solo bloquea los endpoints marcados, nunca la
// telemetría en vivo.
//
// Config por entorno (ver main.go):
//   OJO_USERS="jorge:clave,admin:sha256:<hex>"  — vacío = auth deshabilitada
//   OJO_SESSION_SECRET=<random>               — vacío = secreto efímero
//     (las sesiones mueren al reiniciar el proceso)

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	sessionCookie = "ojo_sess"
	sessionTTL    = 12 * time.Hour
	loginMaxTries = 8               // por IP…
	loginWindow   = time.Minute     // …en esta ventana
)

type Auth struct {
	users  map[string]string // user -> pass plano o "sha256:<hex>"
	secret []byte
	mu     sync.Mutex
	fails  map[string][]time.Time // intentos fallidos por IP
}

// NewAuth parsea "u1:p1,u2:sha256:hex". Devuelve nil si raw está vacío
// (auth deshabilitada — los endpoints gated responden 503 enabled:false).
func NewAuth(raw, secret string) *Auth {
	users := map[string]string{}
	for _, pair := range strings.Split(raw, ",") {
		pair = strings.TrimSpace(pair)
		if i := strings.Index(pair, ":"); i > 0 {
			users[pair[:i]] = pair[i+1:]
		}
	}
	if len(users) == 0 {
		return nil
	}
	sec := []byte(secret)
	if len(sec) == 0 {
		sec = make([]byte, 32)
		_, _ = rand.Read(sec) // secreto efímero — sesiones mueren al reiniciar
	}
	return &Auth{users: users, secret: sec, fails: map[string][]time.Time{}}
}

func (a *Auth) Enabled() bool { return a != nil }

// ---------- cookie firmada ----------

func (a *Auth) sign(payload string) string {
	m := hmac.New(sha256.New, a.secret)
	m.Write([]byte(payload))
	return hex.EncodeToString(m.Sum(nil))
}

func (a *Auth) issue(w http.ResponseWriter, user string) {
	payload := user + "|" + strconv.FormatInt(time.Now().Add(sessionTTL).Unix(), 10)
	val := base64.RawURLEncoding.EncodeToString([]byte(payload)) + "." + a.sign(payload)
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: val, Path: "/",
		HttpOnly: true, SameSite: http.SameSiteLaxMode,
		Secure:   false, // el servicio es HTTP directo (puerto 8078)
		Expires:  time.Now().Add(sessionTTL), MaxAge: int(sessionTTL.Seconds()),
	})
}

// check devuelve el usuario si la cookie es válida y no expiró.
func (a *Auth) check(r *http.Request) string {
	if a == nil {
		return ""
	}
	c, err := r.Cookie(sessionCookie)
	if err != nil {
		return ""
	}
	raw, sig, ok := strings.Cut(c.Value, ".")
	if !ok {
		return ""
	}
	data, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return ""
	}
	payload := string(data)
	if !hmac.Equal([]byte(a.sign(payload)), []byte(sig)) {
		return ""
	}
	user, expStr, ok := strings.Cut(payload, "|")
	if !ok {
		return ""
	}
	exp, err := strconv.ParseInt(expStr, 10, 64)
	if err != nil || time.Now().Unix() > exp {
		return ""
	}
	if _, exists := a.users[user]; !exists {
		return ""
	}
	return user
}

// ---------- handlers ----------

func clientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		if i := strings.LastIndex(xff, ","); i >= 0 {
			return strings.TrimSpace(xff[i+1:])
		}
		return strings.TrimSpace(xff)
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// throttled: true si la IP superó loginMaxTries en loginWindow.
func (a *Auth) throttled(ip string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	now := time.Now()
	keep := a.fails[ip][:0]
	for _, t := range a.fails[ip] {
		if now.Sub(t) < loginWindow {
			keep = append(keep, t)
		}
	}
	a.fails[ip] = keep
	return len(keep) >= loginMaxTries
}

func (a *Auth) markFail(ip string) {
	a.mu.Lock()
	a.fails[ip] = append(a.fails[ip], time.Now())
	a.mu.Unlock()
}

func (a *Auth) validPass(user, pass string) bool {
	want, ok := a.users[user]
	if !ok {
		return false
	}
	if hexHash, isHash := strings.CutPrefix(want, "sha256:"); isHash {
		sum := sha256.Sum256([]byte(pass))
		return subtle.ConstantTimeCompare([]byte(hexHash), []byte(hex.EncodeToString(sum[:]))) == 1
	}
	return subtle.ConstantTimeCompare([]byte(want), []byte(pass)) == 1
}

func (a *Auth) handleLogin(w http.ResponseWriter, r *http.Request) {
	if a == nil {
		writeJSON(w, 503, map[string]any{"enabled": false})
		return
	}
	ip := clientIP(r)
	if a.throttled(ip) {
		writeJSON(w, 429, map[string]any{"error": "demasiados intentos"})
		return
	}
	var in struct {
		User string `json:"user"`
		Pass string `json:"pass"`
	}
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil ||
		!a.validPass(strings.TrimSpace(in.User), in.Pass) {
		a.markFail(ip)
		writeJSON(w, 401, map[string]any{"error": "credenciales inválidas"})
		return
	}
	a.issue(w, strings.TrimSpace(in.User))
	writeJSON(w, 200, map[string]any{"ok": true, "user": strings.TrimSpace(in.User)})
}

func (a *Auth) handleLogout(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: "", Path: "/",
		HttpOnly: true, MaxAge: -1,
	})
	writeJSON(w, 200, map[string]any{"ok": true})
}

func (a *Auth) handleSession(w http.ResponseWriter, r *http.Request) {
	if a == nil {
		writeJSON(w, 200, map[string]any{"enabled": false, "authed": false})
		return
	}
	user := a.check(r)
	writeJSON(w, 200, map[string]any{
		"enabled": true, "authed": user != "", "user": user,
	})
}

// requireAuth envuelve handlers premium: 401 sin sesión válida,
// 503 si el operador no configuró OJO_USERS.
func (a *Auth) requireAuth(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if a == nil {
			writeJSON(w, 503, map[string]any{"error": "auth no configurada"})
			return
		}
		if a.check(r) == "" {
			writeJSON(w, 401, map[string]any{"error": "sesión requerida"})
			return
		}
		h(w, r)
	}
}
