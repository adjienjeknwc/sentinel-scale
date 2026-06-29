#!/bin/sh
# Idempotent pgvector installation and compilation script for postgres:16-alpine container
set -e

echo "Verifying availability of pgvector extension..."

# Check if vector extension is already on path, if not clone and compile from source
if [ ! -f "/usr/local/lib/postgresql/vector.so" ]; then
    echo "pgvector extension not compiled. Building from source..."
    
    # Install build tools dynamically on Alpine
    apk add --no-cache --virtual .build-deps \
        git \
        make \
        gcc \
        musl-dev \
        postgresql-dev \
        clang15 \
        llvm15
        
    git clone --branch v0.5.1 https://github.com/pgvector/pgvector.git /tmp/pgvector
    cd /tmp/pgvector
    
    # Compile & Install
    make
    make install
    
    # Cleanup compilation dependencies
    cd /
    rm -rf /tmp/pgvector
    apk del .build-deps
    
    echo "pgvector compiled and installed successfully from source."
else
    echo "pgvector is already compiled and present in base container."
fi
