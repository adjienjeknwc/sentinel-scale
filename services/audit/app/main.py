import os
import json
import asyncio
import logging
from typing import List
import requests
import numpy as np
from datetime import datetime

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from aiokafka import AIOKafkaConsumer

from .db import engine, Base, save_telemetry_log, save_adversarial_signature, SessionLocal, APITelemetryLog, AdversarialSignature
from .detector import ThreatDetector

# Load environment variables
from dotenv import load_dotenv
load_dotenv()

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("sentinelscale-audit")

app = FastAPI(title="SentinelScale Python AI Audit Service")

app.add_middleware(
	CORSMiddleware,
	allow_origins=["*"],
	allow_credentials=True,
	allow_methods=["*"],
	allow_headers=["*"],
)

KAFKA_BROKER = os.getenv("KAFKA_BROKER", "kafka:9092")
DASHBOARD_URL = os.getenv("DASHBOARD_URL", "http://dashboard:3000/api/alerts")
detector = ThreatDetector()

class ConnectionManager:
	def __init__(self):
		self.active_connections: List[WebSocket] = []

	async def connect(self, websocket: WebSocket):
		await websocket.accept()
		self.active_connections.append(websocket)
		logger.info(f"WebSocket connected. Total clients: {len(self.active_connections)}")

	def disconnect(self, websocket: WebSocket):
		if websocket in self.active_connections:
			self.active_connections.remove(websocket)
			logger.info(f"WebSocket disconnected. Total clients: {len(self.active_connections)}")

	async def broadcast(self, message: str):
		for connection in self.active_connections:
			try:
				await connection.send_text(message)
			except Exception as e:
				logger.error(f"WebSocket send failed: {e}")

manager = ConnectionManager()

@app.on_event("startup")
async def startup_event():
	Base.metadata.create_all(bind=engine)
	logger.info("Database tables verified.")
	asyncio.create_task(consume_kafka_loop())

async def consume_kafka_loop():
	logger.info(f"Connecting to Redpanda/Kafka broker at {KAFKA_BROKER}...")
	consumer = AIOKafkaConsumer(
		"telemetry-raw-logs",
		bootstrap_servers=KAFKA_BROKER,
		group_id="sentinelscale-audit-group",
		auto_offset_reset="earliest",
		enable_auto_commit=True
	)
	
	connected = False
	for i in range(15):
		try:
			await consumer.start()
			connected = True
			logger.info("Successfully connected to Kafka/Redpanda.")
			break
		except Exception as e:
			logger.warning(f"Kafka connection attempt {i+1} failed: {e}. Retrying in 2s...")
			await asyncio.sleep(2)
			
	if not connected:
		logger.critical("Could not connect to Kafka/Redpanda. Exiting consumer loop.")
		return

	try:
		async for msg in consumer:
			try:
				data = json.loads(msg.value.decode("utf-8"))
				logger.info(f"Consumed telemetry message: {data.get('request_id')}")
				await process_telemetry_msg(data)
			except Exception as e:
				logger.error(f"Failed to process telemetry message: {e}")
	finally:
		await consumer.stop()

async def process_telemetry_msg(data: dict):
	payload_text = data.get("payload", "")
	risk_tier = data.get("risk_tier", 1)
	
	risk_score = 0.05
	reason = "Passed Tier 1"
	threat_category = "Clean"
	
	# Tier-2 Local Classification using local ONNX model
	if risk_tier == 2:
		logger.info(f"Triggering Tier 2 (ONNX) check for request {data.get('request_id')}")
		risk_score = detector.run_tier2_onnx(payload_text)
		reason = f"Tier 2 ONNX classifier scored payload with {risk_score:.2f} risk"
		threat_category = "SQL Injection Pattern"
		
		# Tier-3 Gemini Deep Audit: Escalation if score is ambiguous or indicates high risk
		if 0.4 <= risk_score <= 0.7 or risk_score > 0.7:
			risk_tier = 3
			logger.info(f"Escalating request {data.get('request_id')} to Tier 3 (Gemini)")
			risk_score, reason = await detector.run_tier3_gemini(payload_text)
			threat_category = "Zero-Day Prompt Injection"

	ts_str = data.get("timestamp")
	try:
		ts = datetime.fromisoformat(ts_str.replace("Z", "+00:00"))
	except Exception:
		ts = datetime.utcnow()

	# 1. Save every request into api_telemetry_logs (Operational DB store)
	telemetry_log = save_telemetry_log(
		client_ip=data.get("client_ip", "unknown"),
		endpoint=data.get("targeted_endpoint", "/"),
		request_method=data.get("request_method", "POST"),
		latency_ms=int(data.get("latency_ms", 0)),
		ts=ts
	)
	
	# 2. Generate 768-dimensional threat embedding
	embedding = detector.generate_embedding(payload_text)
	
	# 3. If threat is confirmed (score >= 0.5), write to adversarial_signatures
	is_threat = risk_score >= 0.5
	threat_id = None
	if is_threat:
		db_threat = save_adversarial_signature(
			raw_payload=payload_text,
			threat_category=threat_category,
			risk_score=risk_score,
			embedding=embedding
		)
		threat_id = str(db_threat.id)
	
	# Threat Broadcast: If positive threat match triggers at Tier-3, emit to dashboard
	if risk_tier == 3 and risk_score >= 0.6:
		alert_payload = {
			"event": "anomaly_alert",
			"data": {
				"id": threat_id or str(telemetry_log.id),
				"request_id": data.get("request_id"),
				"client_ip": telemetry_log.client_ip,
				"request_method": telemetry_log.request_method,
				"request_path": telemetry_log.endpoint,
				"payload": payload_text,
				"risk_tier": risk_tier,
				"risk_score": risk_score,
				"anomaly_reason": reason,
				"timestamp": telemetry_log.created_at.isoformat()
			}
		}
		
		logger.info(f"Broadcasting Tier 3 threat to WS: {data.get('request_id')}")
		await manager.broadcast(json.dumps(alert_payload))
		
		if DASHBOARD_URL:
			def post_webhook():
				try:
					logger.info(f"Sending webhook alert to dashboard: {DASHBOARD_URL}")
					res = requests.post(DASHBOARD_URL, json=alert_payload, timeout=3)
					logger.info(f"Dashboard webhook response: {res.status_code}")
				except Exception as e:
					logger.error(f"Dashboard webhook POST failed: {e}")
			
			asyncio.get_event_loop().run_in_executor(None, post_webhook)

@app.websocket("/alerts")
async def websocket_alerts(websocket: WebSocket):
	await manager.connect(websocket)
	try:
		while True:
			await websocket.receive_text()
	except WebSocketDisconnect:
		manager.disconnect(websocket)

@app.get("/logs")
def get_logs(limit: int = 100):
	"""Returns the telemetry logs and threat clusters coordinates."""
	db = SessionLocal()
	try:
		# Fetch logs
		logs = db.query(APITelemetryLog).order_by(APITelemetryLog.created_at.desc()).limit(limit).all()
		telemetry_list = []
		for l in logs:
			telemetry_list.append({
				"id": str(l.id),
				"client_ip": l.client_ip,
				"request_method": l.request_method,
				"request_path": l.endpoint,
				"latency_ms": l.latency_ms,
				"timestamp": l.created_at.isoformat(),
				"risk_tier": 1,
				"risk_score": 0.05,
				"anomaly_reason": "Telemetry logging check"
			})

		# Fetch threat vectors
		threats = db.query(AdversarialSignature).order_by(AdversarialSignature.created_at.desc()).limit(limit).all()
		threats_list = []
		embeddings = []
		for t in threats:
			threats_list.append({
				"id": str(t.id),
				"raw_payload": t.raw_payload,
				"threat_category": t.threat_category,
				"risk_score": float(t.risk_score),
				"timestamp": t.created_at.isoformat(),
				"risk_tier": 3 if "Zero-Day" in t.threat_category else 2,
				"anomaly_reason": f"Category: {t.threat_category}"
			})
			embeddings.append(t.embedding)

		# Apply PCA to project threat embeddings to 2D
		if len(threats_list) > 1 and len(embeddings) > 1:
			matrix = np.array(embeddings, dtype=np.float32)
			mean = np.mean(matrix, axis=0)
			centered = matrix - mean
			try:
				_, _, Vt = np.linalg.svd(centered, full_matrices=False)
				projection = np.dot(centered, Vt[:2].T)
				for i, coords in enumerate(projection):
					threats_list[i]["x"] = float(coords[0])
					threats_list[i]["y"] = float(coords[1])
			except Exception as e:
				logger.error(f"PCA calculation failed: {e}")
				for item in threats_list:
					item["x"] = 0.0
					item["y"] = 0.0
		else:
			for item in threats_list:
				item["x"] = 0.0
				item["y"] = 0.0

		return {
			"telemetry": telemetry_list,
			"threats": threats_list
		}
	finally:
		db.close()

@app.get("/health")
def health():
	return {"status": "healthy"}
