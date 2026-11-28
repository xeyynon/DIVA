-- First start of an empty Postgres volume: one login role per service, then the databases.
-- diva = the lead's full stack; the others belong to one development session each.
\set ON_ERROR_STOP on

\getenv identity_pw IDENTITY_DB_PASSWORD
\getenv batch_pw BATCH_DB_PASSWORD
\getenv workflow_pw WORKFLOW_DB_PASSWORD
\getenv issuance_pw ISSUANCE_DB_PASSWORD
\getenv verification_pw VERIFICATION_DB_PASSWORD

CREATE ROLE svc_identity LOGIN PASSWORD :'identity_pw';
CREATE ROLE svc_batch LOGIN PASSWORD :'batch_pw';
CREATE ROLE svc_workflow LOGIN PASSWORD :'workflow_pw';
CREATE ROLE svc_issuance LOGIN PASSWORD :'issuance_pw';
CREATE ROLE svc_verification LOGIN PASSWORD :'verification_pw';

ALTER ROLE svc_identity SET search_path = identity;
ALTER ROLE svc_batch SET search_path = batch;
ALTER ROLE svc_workflow SET search_path = workflow;
ALTER ROLE svc_issuance SET search_path = issuance;
ALTER ROLE svc_verification SET search_path = verification;

CREATE DATABASE diva;
CREATE DATABASE diva_platform;
CREATE DATABASE diva_bw;
CREATE DATABASE diva_iv;

\connect diva
\i /docker-init/per-database.sql
\connect diva_platform
\i /docker-init/per-database.sql
\connect diva_bw
\i /docker-init/per-database.sql
\connect diva_iv
\i /docker-init/per-database.sql
