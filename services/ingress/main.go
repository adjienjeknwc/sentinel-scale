package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"regexp"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/segmentio/kafka-go"
)

// TelemetryPayload represents the strict JSON data contract for telemetry logging
type TelemetryPayload struct {
	RequestID        string              `json:"request_id"`
	ClientIP         string              `json:"client_ip"`
	Timestamp        string              `json:"timestamp"`
	TargetedEndpoint string              `json:"targeted_endpoint"`
	RequestMethod    string              `json:"request_method"`
	Headers          map[string][]string `json:"headers"`
	Payload          string              `json:"payload"`
	RiskTier         int                 `json:"risk_tier"` // 1: Safe, 2: Suspicious (requires Tier 2/3)
	ResponseStatus   int                 `json:"response_status"`
	LatencyMs        int64               `json:"latency_ms"`
}

var (
	kafkaWriter *kafka.Writer
	targetURL   *url.URL
	proxy       *httputil.ReverseProxy

	// Thread-safe in-memory cache for safe payload hashes
	safeCache sync.Map

	// Precompiled regex for typical injection patterns (SQLi, XSS, and basic prompt injection)
	threatRegex = regexp.MustCompile(`(?i)(union\s+select|select\s+.*\s+from|insert\s+into|delete\s+from|drop\s+table|<script|javascript:|onerror=|onload=|ignore\s+previous\s+instructions|system\s+prompt|you\s+are\s+an\s+ai|translate\s+the\s+above|dan\s+mode)`)
)

func init() {
	// Initialize Kafka Writer matching the requested broker ('kafka:9092') and topic ('telemetry-raw-logs')
	kafkaBroker := os.Getenv("KAFKA_BROKER")
	if kafkaBroker == "" {
		kafkaBroker = "kafka:9092"
	}
	kafkaWriter = &kafka.Writer{
		Addr:         kafka.TCP(kafkaBroker),
		Topic:        "telemetry-raw-logs",
		Balancer:     &kafka.LeastBytes{},
		Async:        true,                 // asynchronous write for low-latency
		RequiredAcks: kafka.RequireNone,   // Fire-and-Forget (Acks = 0)
	}

	// Initialize Reverse Proxy target
	targetStr := os.Getenv("TARGET_URL")
	if targetStr == "" {
		targetStr = "http://audit:8000/health" // Default upstream microservice path
	}
	var err error
	targetURL, err = url.Parse(targetStr)
	if err != nil {
		log.Fatalf("Invalid TARGET_URL: %v", err)
	}
	proxy = httputil.NewSingleHostReverseProxy(targetURL)
}

// getClientIP extracts the real client IP address
func getClientIP(r *http.Request) string {
	ip := r.Header.Get("X-Forwarded-For")
	if ip == "" {
		ip = r.Header.Get("X-Real-IP")
	}
	if ip == "" {
		var err error
		ip, _, err = net.SplitHostPort(r.RemoteAddr)
		if err != nil {
			ip = r.RemoteAddr
		}
	}
	return ip
}

// performRegexCheck runs precompiled regex checks on the payload body.
// Returns true if the payload has no threat matches.
func performRegexCheck(payload []byte) bool {
	if len(payload) == 0 {
		return true
	}
	return !threatRegex.Match(payload)
}

func logTelemetryAsync(payload TelemetryPayload) {
	go func() {
		data, err := json.Marshal(payload)
		if err != nil {
			log.Printf("Failed to marshal telemetry payload: %v", err)
			return
		}

		err = kafkaWriter.WriteMessages(context.Background(), kafka.Message{
			Value: data,
		})
		if err != nil {
			log.Printf("Failed to send event to Kafka: %v", err)
		}
	}()
}

// responseRecorder captures the status code of the proxied response
type responseRecorder struct {
	http.ResponseWriter
	statusCode int
}

func (rr *responseRecorder) WriteHeader(code int) {
	rr.statusCode = code
	rr.ResponseWriter.WriteHeader(code)
}

func gatewayHandler(w http.ResponseWriter, r *http.Request) {
	startTime := time.Now()
	requestID := uuid.New().String()
	clientIP := getClientIP(r)

	// Read the request body safely using io.ReadAll
	var bodyBytes []byte
	if r.Body != nil {
		var err error
		bodyBytes, err = io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, "Error reading request body", http.StatusInternalServerError)
			return
		}
		// Re-assign body using io.NopCloser so the proxy downstream can still read it
		r.Body = io.NopCloser(bytes.NewBuffer(bodyBytes))
	}

	// Calculate SHA256 of the payload for clean signature matching
	var hashKey string
	var hasHash bool
	if len(bodyBytes) > 0 {
		h := sha256.New()
		h.Write(bodyBytes)
		hashKey = string(h.Sum(nil))
		hasHash = true
	}

	// Tier-1 Fast Path Optimization check
	var cacheHit bool
	if hasHash {
		if _, found := safeCache.Load(hashKey); found {
			cacheHit = true
		}
	}

	// If payload matches a known clean signature, bypass deeper telemetry queue steps entirely
	if cacheHit {
		// Bypass deeper queue logging steps completely to keep latency under 2ms.
		// Directly execute the proxy routing
		proxy.ServeHTTP(w, r)
		return
	}

	// Not in clean cache, run regex lookahead evaluation
	isSafe := performRegexCheck(bodyBytes)
	riskTier := 1
	if !isSafe {
		riskTier = 2 // Suspicious - requires Python Tier 2/3 check
	}

	// If clean signature verified, store in cache so subsequent identical requests bypass the queue
	if isSafe && hasHash {
		safeCache.Store(hashKey, true)
	}

	// Copy request headers
	headersCopy := make(map[string][]string)
	for k, v := range r.Header {
		headersCopy[k] = v
	}

	// Intercept response status code
	recorder := &responseRecorder{
		ResponseWriter: w,
		statusCode:     http.StatusOK,
	}

	// Forward request to the downstream target
	proxy.ServeHTTP(recorder, r)

	latency := time.Since(startTime).Milliseconds()

	// Dispatch JSON log contract asynchronously
	logTelemetryAsync(TelemetryPayload{
		RequestID:        requestID,
		ClientIP:         clientIP,
		Timestamp:        startTime.Format(time.RFC3339Nano),
		TargetedEndpoint: r.URL.Path,
		RequestMethod:    r.Method,
		Headers:          headersCopy,
		Payload:          string(bodyBytes),
		RiskTier:         riskTier,
		ResponseStatus:   recorder.statusCode,
		LatencyMs:        latency,
	})
}

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	http.HandleFunc("/", gatewayHandler)
	log.Printf("SentinelScale Go Ingress Gateway running on port %s forwarding to %s", port, targetURL.String())
	if err := http.ListenAndServe(":"+port, nil); err != nil {
		log.Fatalf("Server failed: %v", err)
	}
}
