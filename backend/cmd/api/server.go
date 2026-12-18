package main

import (
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	chimiddleware "github.com/go-chi/chi/v5/middleware"
	"github.com/go-chi/cors"

	"github.com/Codecx-Org/FinAI/backend/internal/observability"

	"github.com/Codecx-Org/FinAI/backend/internal/analytics"
	"github.com/Codecx-Org/FinAI/backend/internal/appconfig"
	"github.com/Codecx-Org/FinAI/backend/internal/auth"
	"github.com/Codecx-Org/FinAI/backend/internal/business"
	"github.com/Codecx-Org/FinAI/backend/internal/chat"
	"github.com/Codecx-Org/FinAI/backend/internal/customers"
	"github.com/Codecx-Org/FinAI/backend/internal/expenses"
	"github.com/Codecx-Org/FinAI/backend/internal/inventory"
	"github.com/Codecx-Org/FinAI/backend/internal/invoices"
	"github.com/Codecx-Org/FinAI/backend/internal/orders"
	"github.com/Codecx-Org/FinAI/backend/internal/payments"
	"github.com/Codecx-Org/FinAI/backend/internal/powersync"
	"github.com/Codecx-Org/FinAI/backend/internal/products"
	"github.com/Codecx-Org/FinAI/backend/internal/sales"
	"github.com/Codecx-Org/FinAI/backend/internal/shared/authz"
	"github.com/Codecx-Org/FinAI/backend/internal/shared/config"
	sharedhttp "github.com/Codecx-Org/FinAI/backend/internal/shared/http"
	"github.com/Codecx-Org/FinAI/backend/internal/shared/middleware"
	"github.com/Codecx-Org/FinAI/backend/internal/sync"
	"github.com/Codecx-Org/FinAI/backend/internal/taxes"
	"github.com/Codecx-Org/FinAI/backend/internal/tenancy"
	"github.com/Codecx-Org/FinAI/backend/internal/users"
	"github.com/Codecx-Org/FinAI/backend/internal/waha"
)

type Dependencies struct {
	Config    config.Config
	Ready     func(*http.Request) error
	Auth      *auth.Module
	Tenancy   *tenancy.Module
	Business  *business.Module
	Users     *users.Module
	Products  *products.Module
	Customers *customers.Module
	Taxes     *taxes.Module
	Inventory *inventory.Module
	Orders    *orders.Module
	Sales     *sales.Module
	Expenses  *expenses.Module
	Invoices  *invoices.Module
	Payments  *payments.Module
	Analytics *analytics.Module
	WAHA      *waha.Module
	Authz     *authz.Enforcer
	Chat      *chat.Module
	Sync      *sync.Module
	Powersync *powersync.Module
}

// corsAllowedHeaders lists every request header the clients send.
//
// The web build runs in a browser, so any custom header triggers a CORS
// preflight. go-chi/cors aborts the preflight — replying WITHOUT
// Access-Control-Allow-Origin — as soon as one requested header is missing
// from this list, and the browser then reports "blocked by CORS policy".
// The native app is not subject to CORS, so a header added to the clients but
// forgotten here breaks only the web build.
//
// Keep in sync with the headers set by mobile/lib/api.ts and mobile/sync.
var corsAllowedHeaders = []string{
	"Accept",
	"Authorization",
	"Content-Type",
	"X-Idempotency-Key",
	"X-Request-ID",
	"X-Run-Id", // TanStack AI stream run correlation
	"X-Business-ID",
	"X-Device-Id", // device attribution (mobile/lib/deviceId) — read by middleware.TenantResolution
}

// corsHandler builds the CORS middleware for the given allowed origins.
// Split out from NewRouter so the policy can be exercised in tests.
func corsHandler(allowedOrigins []string) func(http.Handler) http.Handler {
	return cors.Handler(cors.Options{
		AllowedOrigins:   allowedOrigins,
		AllowedMethods:   []string{"GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"},
		AllowedHeaders:   corsAllowedHeaders,
		AllowCredentials: true,
		MaxAge:           300,
	})
}

func NewRouter(deps Dependencies) http.Handler {
	r := chi.NewRouter()

	// Observability: OpenTelemetry tracing + metrics + correlated structured logging.
	// Must be early to capture full latency for load/spike tests. Replaces chi Logger with request-aware logging.
	r.Use(observability.HTTPMiddleware("bizsawa-api"))
	r.Use(chimiddleware.RequestID)
	r.Use(chimiddleware.RealIP)
	r.Use(chimiddleware.Recoverer)
	r.Use(chimiddleware.Timeout(60 * time.Second))
	r.Use(corsHandler(deps.Config.CORS.AllowedOrigins))
	r.Use(middleware.TenantResolution)
	r.Use(middleware.Idempotency)

	r.Get("/health", func(w http.ResponseWriter, r *http.Request) {
		sharedhttp.JSON(w, http.StatusOK, sharedhttp.Envelope{"status": "ok"})
	})

	r.Get("/ready", func(w http.ResponseWriter, r *http.Request) {
		if deps.Ready != nil {
			if err := deps.Ready(r); err != nil {
				sharedhttp.JSON(w, http.StatusServiceUnavailable, sharedhttp.Envelope{"status": "not_ready"})
				return
			}
		}

		sharedhttp.JSON(w, http.StatusOK, sharedhttp.Envelope{"status": "ready"})
	})

	// Observability endpoints (no auth) — for Prometheus scraping and OTel health
	r.Handle("/metrics", observability.MetricsHandler())
	r.Get("/otel/health", func(w http.ResponseWriter, r *http.Request) {
		sharedhttp.JSON(w, http.StatusOK, sharedhttp.Envelope{"status": "ok", "otel": deps.Config.Observability.Enabled, "service": "bizsawa-api"})
	})

	r.Route("/api/v1", func(r chi.Router) {
		r.Get("/status", func(w http.ResponseWriter, r *http.Request) {
			sharedhttp.JSON(w, http.StatusOK, sharedhttp.Envelope{"service": "bizsawa-api", "phase": "invoices-payments"})
		})

		// Public client policy: the mobile app checks this on launch and on
		// foreground to enforce a minimum supported version.
		appConfigHandler := appconfig.NewHandler(appconfig.Config{
			MinSupportedVersion: deps.Config.AppUpdate.MinSupportedVersion,
			LatestVersion:       deps.Config.AppUpdate.LatestVersion,
			StoreURL:            deps.Config.AppUpdate.StoreURL,
			Message:             deps.Config.AppUpdate.Message,
		})
		r.Get("/app-config", appConfigHandler.Get)

		if deps.Auth != nil {
			r.Route("/auth", deps.Auth.RegisterRoutes)
		}

		// Public invite accept — no auth, invited user redeems OTP to join business
		if deps.Users != nil {
			r.Route("/invites", func(r chi.Router) {
				r.Group(func(r chi.Router) {
					deps.Users.RegisterInvitePublicRoutes(r)
				})
			})
		}

		if deps.Tenancy != nil {
			r.Route("/public", deps.Tenancy.RegisterPublicRoutes)
		}

		if deps.Payments != nil {
			r.Route("/mpesa", deps.Payments.RegisterPublicRoutes)
			r.Route("/pesacast", deps.Payments.RegisterPesacastRoutes)
		}

		// Single /subscriptions mount — public callback + auth-protected upgrade/status
		// chi panics on duplicate Mount("/subscriptions"), so register both under one Route
		if deps.Tenancy != nil {
			r.Route("/subscriptions", func(r chi.Router) {
				// Daraja callback — public, no auth
				deps.Tenancy.RegisterCallbackRoute(r)
				// Auth-protected subscription endpoints
				r.Group(func(r chi.Router) {
					if deps.Auth != nil {
						r.Use(deps.Auth.Middleware)
					}

					deps.Tenancy.RegisterRoutes(r)
				})
			})
		}

		r.Group(func(r chi.Router) {
			if deps.Auth != nil {
				r.Use(deps.Auth.Middleware)
			}

			if deps.Users != nil {
				r.Route("/profile", deps.Users.RegisterProfileRoutes)
			}

			if deps.Business != nil {
				r.Route("/businesses", deps.Business.RegisterRoutes)
			}
		})

		r.Group(func(r chi.Router) {
			if deps.Auth != nil {
				r.Use(deps.Auth.Middleware)
			}

			if deps.Authz != nil {
				r.Use(deps.Authz.Middleware)
			}

			if deps.Users != nil {
				r.Route("/businesses/{businessID}/members", deps.Users.RegisterRoutes)
			}

			if deps.Products != nil {
				r.Route("/products", deps.Products.RegisterRoutes)
			}

			if deps.Customers != nil {
				r.Route("/customers", deps.Customers.RegisterRoutes)
			}

			if deps.Taxes != nil {
				r.Route("/taxes", deps.Taxes.RegisterRoutes)
			}

			if deps.Inventory != nil {
				r.Route("/inventory", deps.Inventory.RegisterRoutes)
			}

			if deps.Orders != nil {
				r.Route("/orders", deps.Orders.RegisterRoutes)
			}

			if deps.Sales != nil {
				r.Route("/sales", deps.Sales.RegisterRoutes)
			}

			if deps.Expenses != nil {
				r.Route("/expenses", deps.Expenses.RegisterRoutes)
			}

			if deps.Invoices != nil {
				r.Route("/invoices", deps.Invoices.RegisterRoutes)
			}

			if deps.Payments != nil {
				r.Route("/payments", deps.Payments.RegisterRoutes)
				r.Route("/devices", deps.Payments.RegisterDeviceRoutes)
			}

			if deps.Analytics != nil {
				r.Route("/analytics", deps.Analytics.RegisterRoutes)
			}

			if deps.WAHA != nil {
				r.Route("/waha", deps.WAHA.RegisterRoutes)
			}

			if deps.Chat != nil {
				// Mobile expects POST /api/v1/chatbot/chat (see mobile/hooks/api/useChat.ts) and we also expose /chat/business-owner
				r.Route("/chatbot", func(r chi.Router) {
					r.Post("/chat", deps.Chat.Handler().Chat)
				})
				r.Route("/chat", func(r chi.Router) {
					r.Post("/business-owner", deps.Chat.Handler().Chat)
					r.Post("/stream", deps.Chat.Handler().Stream)
				})
			}

			if deps.Sync != nil {
				r.Route("/sync", deps.Sync.RegisterRoutes)
			}

			if deps.Powersync != nil {
				// POST /api/v1/powersync/token — mints the HS256 token the
				// PowerSync SDK uses as its client credential.
				r.Route("/powersync", deps.Powersync.RegisterRoutes)
			}
		})
	})

	return r
}
