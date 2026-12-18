package appconfig

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestGetReturnsVersionPolicy(t *testing.T) {
	h := NewHandler(Config{
		MinSupportedVersion: "1.3.0",
		LatestVersion:       "1.4.2",
		StoreURL:            "https://play.google.com/store/apps/details?id=com.bizsawa.mobile",
		Message:             "Update required",
	})

	req := httptest.NewRequest(http.MethodGet, "/api/v1/app-config", nil)
	rec := httptest.NewRecorder()
	h.Get(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if got := rec.Header().Get("Cache-Control"); got != "public, max-age=300" {
		t.Fatalf("Cache-Control = %q", got)
	}

	var body response
	if err := json.NewDecoder(rec.Body).Decode(&body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if body.MinSupportedVersion != "1.3.0" || body.LatestVersion != "1.4.2" {
		t.Fatalf("unexpected body: %+v", body)
	}
}

func TestGetOmitsEmptyPolicy(t *testing.T) {
	h := NewHandler(Config{})

	req := httptest.NewRequest(http.MethodGet, "/api/v1/app-config", nil)
	rec := httptest.NewRecorder()
	h.Get(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}

	var body map[string]any
	if err := json.NewDecoder(rec.Body).Decode(&body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(body) != 0 {
		t.Fatalf("expected empty policy, got %v", body)
	}
}
