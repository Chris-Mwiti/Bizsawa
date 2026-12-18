package auth

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"

	"github.com/Codecx-Org/FinAI/backend/internal/shared/middleware"
)

func TestMiddlewarePrefersExplicitBusinessContext(t *testing.T) {
	cfg := Config{SigningKey: "test-signing-key", Issuer: "test-issuer"}
	m := &Module{tokens: NewTokenService(cfg)}

	userID := uuid.New()
	tenantID := uuid.New()
	claimBusinessID := uuid.New()
	headerBusinessID := uuid.New()
	headerTenantID := uuid.New()

	token, err := m.tokens.IssueAccessToken(userID, tenantID, claimBusinessID, []string{"OWNER"})
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/v1/analytics/ai-insights", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-Business-ID", headerBusinessID.String())
	ctx := middleware.WithBusinessID(req.Context(), headerBusinessID)
	ctx = middleware.WithTenantID(ctx, headerTenantID)
	req = req.WithContext(ctx)

	var gotBusinessID, gotTenantID uuid.UUID
	handler := m.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotBusinessID, _ = middleware.BusinessIDFromCtx(r.Context())
		gotTenantID, _ = middleware.TenantIDFromCtx(r.Context())
		w.WriteHeader(http.StatusNoContent)
	}))

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusNoContent {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusNoContent)
	}
	if gotBusinessID != headerBusinessID {
		t.Fatalf("business id = %s, want header %s", gotBusinessID, headerBusinessID)
	}
	if gotTenantID != headerTenantID {
		t.Fatalf("tenant id = %s, want header %s", gotTenantID, headerTenantID)
	}
}

func TestMiddlewareFallsBackToClaimBusinessContext(t *testing.T) {
	cfg := Config{SigningKey: "test-signing-key", Issuer: "test-issuer"}
	m := &Module{tokens: NewTokenService(cfg)}

	userID := uuid.New()
	tenantID := uuid.New()
	businessID := uuid.New()

	token, err := m.tokens.IssueAccessToken(userID, tenantID, businessID, []string{"OWNER"})
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/v1/analytics/ai-insights", nil)
	req.Header.Set("Authorization", "Bearer "+token)

	var gotBusinessID, gotTenantID uuid.UUID
	handler := m.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotBusinessID, _ = middleware.BusinessIDFromCtx(r.Context())
		gotTenantID, _ = middleware.TenantIDFromCtx(r.Context())
		w.WriteHeader(http.StatusNoContent)
	}))

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if gotBusinessID != businessID {
		t.Fatalf("business id = %s, want claim %s", gotBusinessID, businessID)
	}
	if gotTenantID != tenantID {
		t.Fatalf("tenant id = %s, want claim %s", gotTenantID, tenantID)
	}
}
