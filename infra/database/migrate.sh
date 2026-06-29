#!/bin/bash
# Idempotent Database Schema Migration and Seeding Script
set -e

# Default to local PostgreSQL if DATABASE_URL is not set
DB_URL=${DATABASE_URL:-"postgresql://postgres:postgres@localhost:5432/sentinelscale"}

echo "Connecting to PostgreSQL..."
# Run the migration file directly
psql "$DB_URL" -f "$(dirname "$0")/init.sql"

echo "SentinelScale schema migrations and database seed operations completed successfully."
