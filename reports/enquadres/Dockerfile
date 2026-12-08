# Spec 112 (RF-6): relatório diário de enquadres como Cloud Run Job. Só biblioteca padrão do Python + psql do Debian:
# sem pip install. O script roda como usuário sem privilégio e grava o HTML em /tmp (cwd).
FROM python:3.12-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client \
 && rm -rf /var/lib/apt/lists/*

ENV PYTHONUNBUFFERED=1
COPY relatorio.py test_relatorio.py fixture.json /app/
WORKDIR /tmp
USER nobody

ENTRYPOINT ["python3", "/app/relatorio.py"]
