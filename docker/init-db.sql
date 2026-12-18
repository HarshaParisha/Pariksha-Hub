-- Separate databases and least-privilege credentials per owning service
CREATE USER admissions_user WITH PASSWORD 'admissions_dev_pass';
CREATE DATABASE admissions_db OWNER admissions_user;

CREATE USER allocation_user WITH PASSWORD 'allocation_dev_pass';
CREATE DATABASE allocation_db OWNER allocation_user;

CREATE USER scoring_user WITH PASSWORD 'scoring_dev_pass';
CREATE DATABASE scoring_db OWNER scoring_user;

CREATE USER results_user WITH PASSWORD 'results_dev_pass';
CREATE DATABASE results_db OWNER results_user;
