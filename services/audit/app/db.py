import os
from datetime import datetime
from dotenv import load_dotenv
from sqlalchemy import create_engine, Column, String, Integer, Numeric, Text, DateTime
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import declarative_base, sessionmaker
from pgvector.sqlalchemy import Vector
import uuid

# Load environment variables
load_dotenv()

DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://postgres:postgres@postgres:5432/sentinelscale")
DB_POOL_SIZE = int(os.getenv("DB_POOL_SIZE", "20"))
DB_MAX_OVERFLOW = int(os.getenv("DB_MAX_OVERFLOW", "10"))

engine = create_engine(
    DATABASE_URL,
    pool_size=DB_POOL_SIZE,
    max_overflow=DB_MAX_OVERFLOW,
    pool_pre_ping=True
)

SessionLocal = sessionmaker(bind=engine, autocommit=False, autoflush=False)
Base = declarative_base()

# Table 1: operational telemetry metadata
class APITelemetryLog(Base):
    __tablename__ = "api_telemetry_logs"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    client_ip = Column(String(45), nullable=False)
    endpoint = Column(String(255), nullable=False)
    request_method = Column(String(10), nullable=False)
    latency_ms = Column(Integer, nullable=False)
    created_at = Column(DateTime(timezone=True), default=datetime.utcnow)

# Table 2: threat signature tracking
class AdversarialSignature(Base):
    __tablename__ = "adversarial_signatures"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    raw_payload = Column(Text, nullable=False)
    threat_category = Column(String(100), nullable=False)
    risk_score = Column(Numeric(4, 3), nullable=False)
    embedding = Column(Vector(768), nullable=False)
    created_at = Column(DateTime(timezone=True), default=datetime.utcnow)

def save_telemetry_log(client_ip: str, endpoint: str, request_method: str, latency_ms: int, ts: datetime = None) -> APITelemetryLog:
    db = SessionLocal()
    try:
        db_log = APITelemetryLog(
            client_ip=client_ip,
            endpoint=endpoint,
            request_method=request_method,
            latency_ms=latency_ms,
            created_at=ts or datetime.utcnow()
        )
        db.add(db_log)
        db.commit()
        db.refresh(db_log)
        return db_log
    except Exception as e:
        db.rollback()
        raise e
    finally:
        db.close()

def save_adversarial_signature(raw_payload: str, threat_category: str, risk_score: float, embedding: list) -> AdversarialSignature:
    db = SessionLocal()
    try:
        db_sig = AdversarialSignature(
            raw_payload=raw_payload,
            threat_category=threat_category,
            risk_score=risk_score,
            embedding=embedding
        )
        db.add(db_sig)
        db.commit()
        db.refresh(db_sig)
        return db_sig
    except Exception as e:
        db.rollback()
        raise e
    finally:
        db.close()
