# SentinelScale: API Observability & Anomaly Gateway

SentinelScale is a distributed, high-performance API Gatekeeper and Telemetry Observability Engine. It combines low-overhead edge reverse-proxying with adaptive multi-tier threat classification and real-time visualization dashboards.

---

## 1. System Architecture Map

The data flow pipeline routes requests through three distinct protection boundaries:

```
                                Incoming API Request
                                        │
                                        ▼ (Port 8080)
                         ┌─────────────────────────────┐
                         │      Go Ingress Gateway     │
                         │   (Reverse Proxy Forwarder) │
                         └─────────────────────────────┘
                                  │           │
           Async Telemetry Event │           ▼ Pass Clean Request Downstream
                                  │      (Sub-5ms overhead / clean cache bypass)
                                  ▼
                        [Apache Kafka Broker]
                                  │
                  Consume Message │ (telemetry-raw-logs)
                                  ▼
                         ┌─────────────────────────────┐
                         │   Python AI Audit Engine    │
                         │   - Tier 2 ONNX Model       │
                         │   - Tier 3 Gemini Deep Scan │
                         └─────────────────────────────┘
                                  │           │
                    Save Metadata │           ▼ Real-time Alert
                                  │      (WebSocket Stream / alerts Webhook)
                                  ▼           ▼
                      ┌───────────────────┐ ┌────────────────────┐
                      │  PostgreSQL DB    │ │  Next.js Console   │
                      │  - pgvector Store │ │  - Live Stats Grid │
                      └───────────────────┘ │  - D3 Scatterplot  │
                                            └────────────────────┘
```

---

## 2. Core Engineering Highlights

### ⚡ Sub-5ms Ingress Edge
Built in Go using `net/http/httputil` reverse-proxy buffers. Telemetry extraction (headers, path, IP, payload body) is offloaded to detached execution routines, while verified clean payloads are cached (`sync.Map` SHA-256 store) to bypass deeper evaluations entirely, maintaining an edge processing overhead below 1ms.

### 🧠 Adaptive Multi-Tier Threat Classification
- **Tier 1 (Ingress)**: Lightweight local regex and cache validation. Hits pass immediately to downstream servers.
- **Tier 2 (Local ONNX)**: Medium-risk payloads are analyzed by local Transformer models running in `onnxruntime` to identify SQL injection and Unicode obfuscation.
- **Tier 3 (Gemini Deep Scan)**: High-risk or structurally anomalous payloads trigger a semantic evaluation run using the official `google-genai` SDK and returning JSON threat assessments.

### 📊 Database Consolidation via `pgvector`
Leverages a single instance of PostgreSQL 16. Operational metadata is logged to time-indexed tables (`api_telemetry_logs`), while verified threat payloads and their high-dimensional vector embeddings are stored inside `adversarial_signatures` using an HNSW cosine similarity distance index for spatial PCA/SVD coordinate clustering.

---

## 3. Quickstart Installation & Deployment

### Local Container Deployment
You can spin up the entire isolated stack (Go gateway, Redpanda event broker, Python Audit engine, PostgreSQL, Next.js Dashboard) in a private network using Docker Compose:

1. Copy the environment variables blueprint:
   ```bash
   cp .env.example .env
   ```
2. Configure your `GEMINI_API_KEY` inside `.env`.
3. Launch the containers:
   ```bash
   docker-compose up --build -d
   ```

### Running the Verification Test Suites
We provide comprehensive test scripts to validate the systems data loop and resilience limits under load:

1. **Verify Services Health**:
   Make sure you have the mock backend active or start the verification mock services:
   ```bash
   python3 infra/verification/mock_services.py
   ```

2. **Run End-to-End Integration Tests**:
   Verifies T1/T2/T3 parsing and catches WebSocket alerts in real-time:
   ```bash
   python3 tests/test_e2e.py
   ```

3. **Execute High-Throughput Load Testing**:
   Simulates concurrent user pipelines and records performance statistics:
   ```bash
   python3 tests/load_test.py
   ```
   *Note: Results are automatically compiled into `PERFORMANCE_BENCHMARK.md` at the project root.*

4. **Execute Chaos & Resilience Simulation**:
   Triggers mock disconnections for PostgreSQL and Kafka brokers, asserting that logs are buffered in-memory and recovered automatically:
   ```bash
   python3 tests/chaos/chaos_test.py
   ```
