package appconfig

import (
	"net/http"

	sharedhttp "github.com/Codecx-Org/FinAI/backend/internal/shared/http"
)

// Config carries the client version policy served to mobile builds. An empty
// MinSupportedVersion disables the gate (useful in development).
type Config struct {
	MinSupportedVersion string
	LatestVersion       string
	StoreURL            string
	Message             string
}

type Handler struct {
	cfg Config
}

type response struct {
	MinSupportedVersion string `json:"minSupportedVersion,omitempty"`
	LatestVersion       string `json:"latestVersion,omitempty"`
	StoreURL            string `json:"storeUrl,omitempty"`
	Message             string `json:"message,omitempty"`
}

func NewHandler(cfg Config) *Handler {
	return &Handler{cfg: cfg}
}

// Get is public and intentionally cheap: clients poll it on launch and on
// foreground. A short cache keeps the CDN/proxy from hammering the API while
// still letting an operator raise the floor within minutes.
func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "public, max-age=300")
	sharedhttp.JSON(w, http.StatusOK, response{
		MinSupportedVersion: h.cfg.MinSupportedVersion,
		LatestVersion:       h.cfg.LatestVersion,
		StoreURL:            h.cfg.StoreURL,
		Message:             h.cfg.Message,
	})
}
