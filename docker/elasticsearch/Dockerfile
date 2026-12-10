ARG ES_VERSION
FROM docker.elastic.co/elasticsearch/elasticsearch:${ES_VERSION}
# icu_folding on chunk text needs the analysis-icu plugin (docs/specs/ingestion.md).
RUN bin/elasticsearch-plugin install --batch analysis-icu
# The base image already runs as this user; stating it keeps the non-root intent explicit (Trivy DS002).
USER elasticsearch
