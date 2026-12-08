#!/usr/bin/env bash
# Guard "uma SA por servico" (DEC PR-2B; R-D3). Uso: guard-sa-per-service.sh [--root DIR]. Logica em guard-sa-per-service.py. Override para sabotagem: GUARD_PY=/caminho.
exec python3 -I "${GUARD_PY:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/guard-sa-per-service.py}" "$@"
