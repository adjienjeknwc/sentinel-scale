#!/bin/bash
# ==============================================================================
# SentinelScale Production GCP Deployment Script
# This script builds container images, pushes them to Artifact Registry,
# provisions Cloud SQL (PostgreSQL 16) and deploys microservices to Cloud Run.
#
# Requirements:
# - Google Cloud CLI (gcloud) installed and authenticated.
# - Docker running on the host system.
# ==============================================================================

set -e

# --- CONFIGURATION PARAMETERS ---
GCP_PROJECT="YOUR_GCP_PROJECT_ID_HERE"
GCP_REGION="us-central1"
GAR_REPO="sentinelscale-repo"
DB_INSTANCE="sentinelscale-db"
DB_PASSWORD="postgres_secure_password_here"

# Check if project ID is provided
if [ "$GCP_PROJECT" == "YOUR_GCP_PROJECT_ID_HERE" ]; then
    echo "Error: Please edit this script and configure your GCP_PROJECT ID."
    exit 1
fi

echo "======================================================================"
echo "Starting SentinelScale GCP Production Deployment"
echo "Project: $GCP_PROJECT | Region: $GCP_REGION"
echo "======================================================================"

# 1. Enable Required GCP APIs
echo -e "\n[Step 1] Enabling Google Cloud APIs..."
gcloud services enable \
    artifactregistry.googleapis.com \
    run.googleapis.com \
    sqladmin.googleapis.com \
    compute.googleapis.com --project="$GCP_PROJECT"

# 2. Provision Google Artifact Registry Repository
echo -e "\n[Step 2] Provisioning Artifact Registry repository..."
if ! gcloud artifacts repositories describe "$GAR_REPO" --location="$GCP_REGION" --project="$GCP_PROJECT" &>/dev/null; then
    gcloud artifacts repositories create "$GAR_REPO" \
        --repository-format=docker \
        --location="$GCP_REGION" \
        --description="SentinelScale Microservice Container Repository" \
        --project="$GCP_PROJECT"
else
    echo "-> Repository $GAR_REPO already exists."
fi

# Authenticate local Docker with GCP Artifact Registry
echo "Configuring Docker credential helper..."
gcloud auth configure-docker "$GCP_REGION-docker.pkg.dev" --quiet --project="$GCP_PROJECT"

# 3. Build & Tag Container Images
echo -e "\n[Step 3] Compiling and tagging Docker images..."
INGRESS_IMAGE="$GCP_REGION-docker.pkg.dev/$GCP_PROJECT/$GAR_REPO/ingress:latest"
AUDIT_IMAGE="$GCP_REGION-docker.pkg.dev/$GCP_PROJECT/$GAR_REPO/audit:latest"
DASHBOARD_IMAGE="$GCP_REGION-docker.pkg.dev/$GCP_PROJECT/$GAR_REPO/dashboard:latest"

echo "Building Go Ingress Proxy..."
docker build -t "$INGRESS_IMAGE" ./services/ingress

echo "Building Python AI Audit Service..."
docker build -t "$AUDIT_IMAGE" ./services/audit

echo "Building Next.js Dashboard UI..."
docker build -t "$DASHBOARD_IMAGE" ./services/dashboard

# 4. Push Containers to Artifact Registry
echo -e "\n[Step 4] Pushing images to Google Artifact Registry..."
docker push "$INGRESS_IMAGE"
docker push "$AUDIT_IMAGE"
docker push "$DASHBOARD_IMAGE"

# 5. Provision Managed Cloud SQL PostgreSQL Instance
echo -e "\n[Step 5] Provisioning Cloud SQL PostgreSQL 16 instance..."
if ! gcloud sql instances describe "$DB_INSTANCE" --project="$GCP_PROJECT" &>/dev/null; then
    gcloud sql instances create "$DB_INSTANCE" \
        --database-version=POSTGRES_16 \
        --tier=db-f1-micro \
        --region="$GCP_REGION" \
        --project="$GCP_PROJECT"
    
    # Set postgres database user password
    gcloud sql users set-password postgres \
        --instance="$DB_INSTANCE" \
        --password="$DB_PASSWORD" \
        --project="$GCP_PROJECT"
        
    # Create database sentinelscale
    gcloud sql databases create sentinelscale \
        --instance="$DB_INSTANCE" \
        --project="$GCP_PROJECT"
else
    echo "-> Cloud SQL Instance $DB_INSTANCE already exists."
fi

# Retrieve Database Connection Name
DB_CONN=$(gcloud sql instances describe "$DB_INSTANCE" --format="value(connectionName)" --project="$GCP_PROJECT")
echo "Database Connection Name: $DB_CONN"

# 6. Deploy Stateless Services to Google Cloud Run
echo -e "\n[Step 6] Deploying Python Audit service to Cloud Run..."
# Ensure Cloud SQL connection is mounted and DB URL points to SQL Proxy socket
gcloud run deploy audit \
    --image="$AUDIT_IMAGE" \
    --platform=managed \
    --region="$GCP_REGION" \
    --allow-unauthenticated \
    --set-env-vars="GEMINI_API_KEY=$GEMINI_API_KEY,DATABASE_URL=postgresql://postgres:$DB_PASSWORD@/sentinelscale?host=/cloudsql/$DB_CONN" \
    --add-cloudsql-instances="$DB_CONN" \
    --project="$GCP_PROJECT"

# Get Audit URL
AUDIT_URL=$(gcloud run services describe audit --platform=managed --region="$GCP_REGION" --format="value(status.url)" --project="$GCP_PROJECT")
echo "Audit Service URL: $AUDIT_URL"

echo -e "\nDeploying Go Ingress Gateway to Cloud Run..."
gcloud run deploy Ingress \
    --image="$INGRESS_IMAGE" \
    --platform=managed \
    --region="$GCP_REGION" \
    --allow-unauthenticated \
    --set-env-vars="TARGET_URL=$AUDIT_URL/health" \
    --project="$GCP_PROJECT"

# Get Ingress URL
INGRESS_URL=$(gcloud run services describe Ingress --platform=managed --region="$GCP_REGION" --format="value(status.url)" --project="$GCP_PROJECT")
echo "Ingress Service URL: $INGRESS_URL"

echo -e "\nDeploying Next.js Dashboard to Cloud Run..."
gcloud run deploy dashboard \
    --image="$DASHBOARD_IMAGE" \
    --platform=managed \
    --region="$GCP_REGION" \
    --allow-unauthenticated \
    --set-env-vars="NEXT_PUBLIC_API_URL=$AUDIT_URL" \
    --project="$GCP_PROJECT"

# Get Dashboard URL
DASHBOARD_URL=$(gcloud run services describe dashboard --platform=managed --region="$GCP_REGION" --format="value(status.url)" --project="$GCP_PROJECT")

echo "======================================================================"
echo "SentinelScale Cloud Deployment Completed!"
echo "======================================================================"
echo "Ingress Gateway Edge Endpoint: $INGRESS_URL"
echo "FastAPI Audit Service Endpoint: $AUDIT_URL"
echo "Next.js Console Dashboard UI:   $DASHBOARD_URL"
echo "======================================================================"
