# SentinelScale: Setup and Scaling Guide

This guide details configuring production credentials for the **Gemini API** and scaling event broker parameters to support high-throughput environments.

---

## 1. Production Gemini API Configuration

To enable **Tier 3 Deep Audits** using real-time zero-day prompt injection evaluations, you must hook up production credentials:

1. **Obtain API Key**:
   - Access the Google AI Studio console at [Google AI Studio](https://aistudio.google.com/).
   - Generate a new API Key for the Gemini API.

2. **Environment Injection**:
   - Locate the `.env` file at the root directory of your workspace (or copy the blueprint `.env.example` to `.env`).
   - Set the `GEMINI_API_KEY` variable:
     ```env
     GEMINI_API_KEY=AIzaSyA1...your_real_key_here...
     ```
   - Restart the Docker Compose containers to mount the environment changes:
     ```bash
     docker compose down && docker compose up -d
     ```
   - The Python Audit container will detect the key, instantiate the official `google-genai` client using `genai.Client(api_key=key)`, and execute real-time evaluations targeting the `gemini-1.5-flash` model.

---

## 2. High-Throughput Kafka / Redpanda Scaling

If API traffic grows (scaling past thousands of requests per second), you must expand the event broker data loop to avoid latency lag spikes.

### A. Increase Topic Partitions
A topic partition is the base unit of scalability in Kafka/Redpanda. A single partition can only be consumed by a single worker thread inside a consumer group. To scale consumers, you must increase partitions:

1. **Configure Partitions**:
   Modify the topic initialization script (`docker-compose.yml` setup container) or run `rpk` directly to create the topic with multiple partitions (e.g. 8 partitions):
   ```bash
   rpk topic create telemetry-raw-logs --partitions 8 --brokers redpanda:9092
   ```

### B. Scale Consumer Instances
Once the topic is split into 8 partitions, you can spin up multiple parallel container workers for the Python Audit microservice.

1. **Scale Containers with Docker Compose**:
   Run compose scale to launch 4 parallel Python Audit engines:
   ```bash
   docker compose up -d --scale audit=4
   ```
   Each container joins the same group `sentinelscale-audit-group` (configured in `main.py`). Redpanda automatically distributes the 8 partitions across the available containers, allocating 2 partitions per worker process.

### C. Optimize Consumer Groups & Tunings
To avoid backpressure delays:
- **Tune Batch Sizes** (`aiokafka` settings): Increase `max_poll_records` in `main.py` so that a consumer thread pulls and executes ONNX classification checks in batched numpy arrays rather than processing single items.
- **Enable Offset Autocommit**: Keep autocommit enabled with reasonable commit intervals to minimize broker coordination overhead.
- **Partition Key Routing**: Modify the Go Ingress publisher in `main.go` to balance messages across partition indexes by using a partition key (e.g., hashing the client IP: `kafka.Message{Key: []byte(clientIP), Value: data}`). This ensures traffic from the same client routes to the same worker, helping construct sequential session contexts.
