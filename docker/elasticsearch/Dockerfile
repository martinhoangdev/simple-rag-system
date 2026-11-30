ARG ES_VERSION
FROM docker.elastic.co/elasticsearch/elasticsearch:${ES_VERSION}
# icu_folding on chunk text needs the analysis-icu plugin (docs/specs/ingestion.md).
RUN bin/elasticsearch-plugin install --batch analysis-icu
