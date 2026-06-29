# SentinelScale Developer Manual & Contributing Guidelines

This document outlines the file layout, processing thresholds, and guidelines for developing features for the **SentinelScale** microservice architecture.

---

## 1. File Structure Layout

The repository is divided into isolated service domains and infra layers:

```
├── docker-compose.yml           # Root orchestration mapping networks & volumes
├── .env.example                 # Environment configuration blueprints
├── tests/                       # Test suites
│   ├── test_e2e.py              # End-to-End integration tests
│   └── load_test.py             # High-throughput benchmark test
├── infra/                       # Database and migrations folder
│   └── database/
│       ├── 00_build_pgvector.sh # Alpine compilation script for pgvector binaries
│       ├── init.sql             # Table schemas, indexes, and baseline seeds
│       └── migrate.sh           # Local migrations runner shell script
└── services/                    # Microservices
    ├── ingress/                 # Go Ingress Gateway (HTTP proxy / broker)
    │   ├── main.go              # Proxy handlers, regex lookahead, and Tier-1 cache
    │   ├── go.mod               # Go module dependencies
    │   └── Dockerfile           # Multi-stage optimized builder
    ├── audit/                   # Python AI Audit Engine
    │   ├── pyproject.toml       # Python dependencies (fastapi, onnxruntime, etc.)
    │   ├── Dockerfile           # Multi-stage python container
    │   ├── app/
    │   │   ├── main.py          # FastAPI app, Kafka consumer loop, and WS stream
    │   │   ├── detector.py      # ONNX local runtimes and Gemini SDK client logic
    │   │   └── db.py            # PostgreSQL pool and SQLAlchemy mappings
    │   └── tests/
    │       └── test_audit.py    # Pytest unit tests for processings
    └── dashboard/               # Next.js Dashboard UI
        ├── package.json         # Tailwind v4, D3, and dependencies
        ├── next.config.js       # App router configs
        ├── postcss.config.js    # Tailwind PostCSS compiler plugin hook
        ├── app/
        │   ├── globals.css      # CSS styling and custom glassmorphism layers
        │   ├── layout.tsx       # Global template structure
        │   └── page.tsx         # Dashboard workspace layout and D3.js plots
        └── Dockerfile           # Production compiler build container
```

---

## 2. Multi-Tier Risk Routing Score Thresholds

SentinelScale enforces an **Adaptive Multi-Tier Risk Routing** architecture:

```
  [HTTP Request]
        │
        ▼
┌─────────────────────────────┐
│  Tier 1 Ingress Gateway     │ 
│  - Hashed clean cache match?│──► [PASS DIRECTLY TO UPSTREAM] (<2ms)
│  - Threat Regex lookahead?  │
└─────────────────────────────┘
        │
        ▼ Flagged (Tier 2)
┌─────────────────────────────┐
│  Tier 2 Python ONNX Model   │
│  - Score < 0.5?             │──► [SAVE AS SAFE LOG]
│  - Score 0.4 to 0.7?        │
└─────────────────────────────┘
        │
        ▼ Ambiguous / Anomalous (Tier 3)
┌─────────────────────────────┐
│  Tier 3 Gemini SDK Deep Scan│
│  - Score >= 0.6?            │──► [EMIT CRITICAL WEBSOCKET ALERT]
│  - Score >= 0.5?            │──► [SAVE TO ADVERSARIAL_SIGNATURES VECTOR STORE]
└─────────────────────────────┘
```

### Metrics & Threshold Settings
- **In-Memory Cache (Tier 1)**: Caches SHA-256 hashes of payloads verified clean. Hits bypass Kafka logging and regex entirely to guarantee `<2ms` latency.
- **ONNX Classifier (Tier 2)**: Outputs a confidence rating between `0.0` and `1.0`.
  - **Score < 0.5**: Considered safe traffic. Saved to `api_telemetry_logs` with Tier 2 flag.
  - **Score 0.4 to 0.7 (Ambiguous)**: Triggers immediate escalation to Tier 3.
  - **Score > 0.7**: High confidence threat, escalates to Tier 3.
- **Gemini deep audit (Tier 3)**: Evaluated using the official `google-genai` SDK and return structured JSON.
  - **Score >= 0.5**: Deemed confirmed threat. Captured with its 768-dim embedding inside `adversarial_signatures`.
  - **Score >= 0.6**: Triggers broadcast loop. Emits real-time warning payload to the alerts drawer of the Next.js control plane via WebSocket and HTTP POST webhooks.

---

## 3. D3.js Threat Clusters Map Guidelines

The Adversarial Scatter Plot in `services/dashboard/app/page.tsx` utilizes SVG nodes to map PCA coordinate metrics:

### Visual Mapping:
- **Red Nodes (Tier 3)**: Represent verified zero-day injections. Drawn with larger radius (`r=9`) and vibrant red fill (`#ef4444`).
- **Orange Nodes (Tier 2)**: Represent local ONNX anomalies. Drawn with intermediate radius (`r=7`) and orange fill (`#f59e0b`).
- **Cluster Centers**: The Python service PCA projects coordinates so that similar signatures bundle together (Tier 3 clustered around `(0.8, 0.8)`, Tier 2 around `(0.2, 0.2)`).

### Interactive Toolkit Events:
- **`mouseover`**: Triggers `#scatterplot-tooltip` opacity change, populating dynamic HTML containing the payload text preview, score, and signature category.
- **`click`**: Updates React state primitive `selectedThreat`. Triggers the slide-up operations inspection drawer displaying the full raw payload.
- **Transitions**: Nodes possess a transition timer to scale up by `1.5x` smoothly on hover.

### Guidelines for Canvas Updates:
- If adding dimensions or colors, configure the scale boundaries inside the D3 `useEffect` block.
- Always clear previous visual elements before rendering: `svg.selectAll("*").remove()` to prevent chart layer duplication overlaps on state refresh.
