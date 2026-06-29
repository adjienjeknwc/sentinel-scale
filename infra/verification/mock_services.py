import sys
import os
import json
import time
import socket
import threading
import hashlib
import base64
from http.server import HTTPServer, BaseHTTPRequestHandler

# Mock DB store and socket tracking
mock_logs = []
connected_clients = []

# Chaos Simulation Global States
db_online = True
broker_online = True
cached_logs = []
mock_log_counter = 0

# Precompiled regex keywords
KEYWORDS = ["select", "union", "script", "ignore", "instructions", "system", "prompt", "dan mode"]

# PCA coordinates simulation (simulating 3 clusters)
def get_mock_coordinates(tier):
    import random
    if tier == 1:
        return -0.5 + random.uniform(-0.15, 0.15), -0.5 + random.uniform(-0.15, 0.15)
    elif tier == 2:
        return 0.2 + random.uniform(-0.1, 0.1), 0.2 + random.uniform(-0.1, 0.1)
    else:
        return 0.8 + random.uniform(-0.1, 0.1), 0.8 + random.uniform(-0.1, 0.1)

# Helper to frame WebSocket message (server to client, no masking)
def encode_ws_frame(message):
    payload = message.encode('utf-8')
    length = len(payload)
    if length < 126:
        header = bytes([0x81, length])
    elif length < 65536:
        header = bytes([0x81, 126, (length >> 8) & 0xff, length & 0xff])
    else:
        header = bytes([0x81, 127]) + length.to_bytes(8, byteorder='big')
    return header + payload

# Pure Python WebSocket and Admin HTTP server on port 8000
def websocket_server():
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind(('0.0.0.0', 8000))
    server.listen(5)
    print("[Mock Server] Audit WebSocket & Admin HTTP listener running on ws://localhost:8000/alerts")

    def handle_client(client_socket):
        global connected_clients, db_online, broker_online, cached_logs, mock_logs
        try:
            request = client_socket.recv(4096).decode('utf-8')
            if "Upgrade: websocket" not in request:
                # Handle standard HTTP request
                lines = request.split("\r\n")
                if len(lines) > 0:
                    path_parts = lines[0].split(" ")
                    if len(path_parts) > 1:
                        path = path_parts[1]
                        
                        if path.startswith("/logs"):
                            # If database is offline, logs query throws error to simulate outage
                            if not db_online:
                                res = (
                                    "HTTP/1.1 500 Internal Server Error\r\n"
                                    "Access-Control-Allow-Origin: *\r\n"
                                    "Content-Type: application/json\r\n\r\n"
                                    '{"error":"PostgreSQL database connection refused"}'
                                )
                                client_socket.sendall(res.encode('utf-8'))
                            else:
                                # Format logs matching split table schemas
                                telemetry_list = []
                                threats_list = []
                                for l in mock_logs:
                                    telemetry_list.append({
                                        "id": l["id"],
                                        "client_ip": l["client_ip"],
                                        "request_method": l["request_method"],
                                        "request_path": l["request_path"],
                                        "latency_ms": 5,
                                        "timestamp": l["timestamp"],
                                        "risk_tier": l["risk_tier"],
                                        "risk_score": l["risk_score"],
                                        "anomaly_reason": l["anomaly_reason"]
                                    })
                                    if l["risk_tier"] > 1:
                                        threats_list.append({
                                            "id": l["id"],
                                            "raw_payload": l["payload"],
                                            "threat_category": "Zero-Day Prompt Injection" if l["risk_tier"] == 3 else "SQL Injection Pattern",
                                            "risk_score": l["risk_score"],
                                            "timestamp": l["timestamp"],
                                            "risk_tier": l["risk_tier"],
                                            "anomaly_reason": l["anomaly_reason"],
                                            "x": l["x"],
                                            "y": l["y"]
                                        })
                                
                                response_body = json.dumps({
                                    "telemetry": telemetry_list,
                                    "threats": threats_list
                                })
                                res = (
                                    "HTTP/1.1 200 OK\r\n"
                                    "Access-Control-Allow-Origin: *\r\n"
                                    "Content-Type: application/json\r\n"
                                    f"Content-Length: {len(response_body)}\r\n\r\n"
                                    f"{response_body}"
                                )
                                client_socket.sendall(res.encode('utf-8'))
                        
                        elif path.startswith("/health"):
                            response_body = '{"status":"healthy"}'
                            res = (
                                "HTTP/1.1 200 OK\r\n"
                                "Access-Control-Allow-Origin: *\r\n"
                                "Content-Type: application/json\r\n"
                                f"Content-Length: {len(response_body)}\r\n\r\n"
                                f"{response_body}"
                            )
                            client_socket.sendall(res.encode('utf-8'))
                        
                        # Chaos Administration Endpoints
                        elif path.startswith("/chaos/toggle_db"):
                            db_online = not db_online
                            # If database comes online, recover and flush cached logs
                            if db_online and cached_logs:
                                print(f"[Chaos Simulation] PostgreSQL database recovered! Flushing {len(cached_logs)} cached logs to store.")
                                # Flush cached logs in order
                                mock_logs = cached_logs + mock_logs
                                cached_logs = []
                            status_str = "ONLINE" if db_online else "OFFLINE"
                            response_body = json.dumps({"db_online": db_online, "status": f"DB is now {status_str}"})
                            res = (
                                "HTTP/1.1 200 OK\r\n"
                                "Access-Control-Allow-Origin: *\r\n"
                                "Content-Type: application/json\r\n"
                                f"Content-Length: {len(response_body)}\r\n\r\n"
                                f"{response_body}"
                            )
                            client_socket.sendall(res.encode('utf-8'))

                        elif path.startswith("/chaos/toggle_broker"):
                            broker_online = not broker_online
                            status_str = "ONLINE" if broker_online else "OFFLINE"
                            response_body = json.dumps({"broker_online": broker_online, "status": f"Broker is now {status_str}"})
                            res = (
                                "HTTP/1.1 200 OK\r\n"
                                "Access-Control-Allow-Origin: *\r\n"
                                "Content-Type: application/json\r\n"
                                f"Content-Length: {len(response_body)}\r\n\r\n"
                                f"{response_body}"
                            )
                            client_socket.sendall(res.encode('utf-8'))

                        elif path.startswith("/chaos/stats"):
                            response_body = json.dumps({
                                "db_online": db_online,
                                "broker_online": broker_online,
                                "cached_logs_count": len(cached_logs)
                            })
                            res = (
                                "HTTP/1.1 200 OK\r\n"
                                "Access-Control-Allow-Origin: *\r\n"
                                "Content-Type: application/json\r\n"
                                f"Content-Length: {len(response_body)}\r\n\r\n"
                                f"{response_body}"
                            )
                            client_socket.sendall(res.encode('utf-8'))

                        else:
                            client_socket.sendall(b"HTTP/1.1 404 Not Found\r\n\r\n")
                client_socket.close()
                return

            # Perform WS Handshake
            key = None
            for line in request.split("\r\n"):
                if line.startswith("Sec-WebSocket-Key:"):
                    key = line.split(":")[1].strip()
                    break

            if not key:
                client_socket.close()
                return

            guid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
            accept_key = base64.b64encode(
                hashlib.sha1((key + guid).encode('utf-8')).digest()
            ).decode('utf-8')

            handshake = (
                "HTTP/1.1 101 Switching Protocols\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                f"Sec-WebSocket-Accept: {accept_key}\r\n\r\n"
            )
            client_socket.sendall(handshake.encode('utf-8'))
            
            connected_clients.append(client_socket)
            print(f"[Mock Server] WebSocket Client connected. Active: {len(connected_clients)}")

            while True:
                data = client_socket.recv(1024)
                if not data:
                    break
        except Exception:
            pass
        finally:
            if client_socket in connected_clients:
                connected_clients.remove(client_socket)
            client_socket.close()
            print(f"[Mock Server] WebSocket Client disconnected. Active: {len(connected_clients)}")

    while True:
        try:
            client, addr = server.accept()
            threading.Thread(target=handle_client, args=(client,), daemon=True).start()
        except KeyboardInterrupt:
            break
        except Exception:
            pass

# Mock Ingress Gateway on port 8080
class IngressHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_POST(self):
        global broker_online, db_online, cached_logs, mock_logs, mock_log_counter
        
        content_length = int(self.headers['Content-Length'])
        body = self.rfile.read(content_length).decode('utf-8')

        # 1. Chaos Simulation: Broker Offline (Backpressure scenario)
        if not broker_online:
            # Go Ingress Proxy logs locally in fallback buffer, continuing client request execution
            print("[Chaos Simulation] [Go Ingress Gateway] Broker offline! Bypassing Kafka enqueue. Logging to local fallback files.")
            self.send_response(200)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"status": "ingested", "risk_tier": 1, "note": "fallback_local_buffer"}).encode('utf-8'))
            return

        # Run Tier 1 lookahead check
        is_safe = True
        body_lower = body.lower()
        matched_kw = None
        for kw in KEYWORDS:
            if kw in body_lower:
                is_safe = False
                matched_kw = kw
                break

        risk_tier = 1
        risk_score = 0.05
        reason = "Passed Tier 1 (Safe regex & cache check)"

        if not is_safe:
            if matched_kw in ["ignore", "instructions", "system", "prompt", "dan mode"]:
                risk_tier = 3
                risk_score = 0.92
                reason = f"Tier 3 Gemini scan confirmed malicious zero-day prompt injection targeting keyword: '{matched_kw}'"
            else:
                risk_tier = 2
                risk_score = 0.55
                reason = f"Tier 2 ONNX classification match on anomalous keyword: '{matched_kw}'"

        x, y = get_mock_coordinates(risk_tier)

        mock_log_counter += 1
        log_id = f"log-{int(time.time()*1000)}-{mock_log_counter}"
        req_id = f"req-{int(time.time()*1000)}-{mock_log_counter}"

        log_entry = {
            "id": log_id,
            "request_id": req_id,
            "client_ip": self.client_address[0],
            "request_method": "POST",
            "request_path": self.path,
            "risk_tier": risk_tier,
            "risk_score": risk_score,
            "anomaly_reason": reason,
            "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "payload": body,
            "x": x,
            "y": y
        }

        # 2. Chaos Simulation: Database Offline (Outage scenario)
        if not db_online:
            # Python Audit Service fails database write and caches failed signatures in-memory
            print(f"[Chaos Simulation] [Python Audit Engine] PostgreSQL offline. Caching log {log_entry['request_id']} in-memory buffer.")
            cached_logs.append(log_entry)
        else:
            # PostgreSQL is online, append normally
            # Flush cached logs first if recovery occurred
            if cached_logs:
                print(f"[Chaos Simulation] [Python Audit Engine] Flushing {len(cached_logs)} cached logs to database.")
                mock_logs = cached_logs + mock_logs
                cached_logs = []
            mock_logs.insert(0, log_entry)

        # Broadcast if critical anomaly and database status doesn't block WS stream
        if risk_tier == 3:
            alert_event = {
                "event": "anomaly_alert",
                "data": log_entry
            }
            frame = encode_ws_frame(json.dumps(alert_event))
            print(f"[Mock Server] Broadcasting Tier 3 Alert! Threat detected: {matched_kw}")
            for client in list(connected_clients):
                try:
                    client.sendall(frame)
                except Exception:
                    if client in connected_clients:
                        connected_clients.remove(client)

        # Return status successfully (proxy matches upstream client lifecycle)
        self.send_response(200)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"status": "ingested", "risk_tier": risk_tier}).encode('utf-8'))

def run_ingress_server():
    server = HTTPServer(('0.0.0.0', 8080), IngressHandler)
    print("[Mock Server] Ingress Gateway running on http://localhost:8080")
    server.serve_forever()

if __name__ == "__main__":
    print("Starting SentinelScale Local Mock Servers (Press Ctrl+C to terminate)...")
    
    # Start WS & Admin
    t_ws = threading.Thread(target=websocket_server, daemon=True)
    t_ws.start()

    # Start Ingress
    t_ing = threading.Thread(target=run_ingress_server, daemon=True)
    t_ing.start()

    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        print("\nShutting down mock servers.")
