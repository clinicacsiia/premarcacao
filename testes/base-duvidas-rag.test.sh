#!/usr/bin/env bash
# Roda testes/base-duvidas-rag.test.sql num Postgres LOCAL (precisa de psql e do servidor Postgres 14+ com pg_trgm, unaccent e pgcrypto).
# Uso:  PGHOST=/caminho/do/socket PGPORT=5432 PGUSER=meuuser testes/base-duvidas-rag.test.sh [banco_de_teste]
# ATENÇÃO: o teste APAGA e recria os esquemas public, extensions e auth do banco indicado. Use um banco descartável, NUNCA o de produção.
set -euo pipefail
cd "$(dirname "$0")/.."
BANCO="${1:-t}"
case "${PGHOST:-}" in *supabase*) echo "Recusado: PGHOST aponta para o Supabase."; exit 2;; esac
psql -X -q -d "$BANCO" -f testes/base-duvidas-rag.test.sql
