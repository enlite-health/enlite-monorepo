#!/usr/bin/env bash
# Guard de dono de dominio (DEC PR-2B). Uso: guard-domain-ownership.sh --all [--base REF] | --owner X --writers | --write-baseline
# A logica mora em guard-domain-ownership.py (parser de literal TS). Override para sabotagem: GUARD_PY=/caminho.
exec python3 -I "${GUARD_PY:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/guard-domain-ownership.py}" "$@"
