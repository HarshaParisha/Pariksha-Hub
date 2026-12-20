#!/bin/sh
set -e

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
  CREATE USER admissions_user WITH PASSWORD '${ADMISSIONS_DB_PASS}';
  CREATE DATABASE admissions_db OWNER admissions_user;

  CREATE USER allocation_user WITH PASSWORD '${ALLOCATION_DB_PASS}';
  CREATE DATABASE allocation_db OWNER allocation_user;

  CREATE USER scoring_user WITH PASSWORD '${SCORING_DB_PASS}';
  CREATE DATABASE scoring_db OWNER scoring_user;

  CREATE USER results_user WITH PASSWORD '${RESULTS_DB_PASS}';
  CREATE DATABASE results_db OWNER results_user;
EOSQL
