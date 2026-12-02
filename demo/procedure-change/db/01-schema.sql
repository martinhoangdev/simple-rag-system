-- Synthetic insurance schema for the procedure-change demo. All names and data are fictional.
-- Objects belong to poistenie_owner (00-roles.sh): mcp_agent reads them and changes them only through change_control.
SET ROLE poistenie_owner;
CREATE SCHEMA poistenie;
SET search_path = poistenie;

CREATE TABLE region (
  kod         text PRIMARY KEY,
  nazov       text NOT NULL,
  koeficient  numeric(4,2) NOT NULL
);

CREATE TABLE klient (
  id               serial PRIMARY KEY,
  meno             text NOT NULL,
  priezvisko       text NOT NULL,
  datum_narodenia  date NOT NULL,
  region_kod       text NOT NULL REFERENCES region,
  email            text,
  telefon          text,
  vytvoreny        date NOT NULL
);

CREATE TABLE sprostredkovatel (
  id       serial PRIMARY KEY,
  kod      text NOT NULL UNIQUE,
  nazov    text NOT NULL,
  aktivny  boolean NOT NULL DEFAULT true
);

-- zakladna_sadzba: PZP and ZIV = annual base in EUR; HAV and DOM = per mille of suma_poistenia.
CREATE TABLE produkt (
  id                serial PRIMARY KEY,
  kod               text NOT NULL UNIQUE,
  nazov             text NOT NULL,
  typ               text NOT NULL CHECK (typ IN ('PZP', 'HAV', 'DOM', 'ZIV')),
  zakladna_sadzba   numeric(10,2) NOT NULL,
  sadzba_provizie   numeric(5,4) NOT NULL
);

CREATE TABLE zmluva (
  id                   serial PRIMARY KEY,
  cislo                text NOT NULL UNIQUE,
  klient_id            int NOT NULL REFERENCES klient,
  produkt_id           int NOT NULL REFERENCES produkt,
  sprostredkovatel_id  int REFERENCES sprostredkovatel,
  uzatvorena           date NOT NULL,
  zaciatok             date NOT NULL,
  koniec               date,
  stav                 text NOT NULL CHECK (stav IN ('AKTIVNA', 'POZASTAVENA', 'UKONCENA')),
  frekvencia           text NOT NULL CHECK (frekvencia IN ('MESACNE', 'STVRTROCNE', 'POLROCNE', 'ROCNE')),
  suma_poistenia       numeric(12,2)
);

CREATE TABLE vozidlo (
  zmluva_id   int PRIMARY KEY REFERENCES zmluva,
  ecv         text NOT NULL,
  vin         text NOT NULL,
  palivo      text NOT NULL CHECK (palivo IN ('BENZIN', 'NAFTA', 'HYBRID', 'ELEKTRO', 'LPG')),
  vykon_kw    int NOT NULL,
  rok_vyroby  int NOT NULL
);

CREATE TABLE bonus_malus_trieda (
  trieda      text PRIMARY KEY,
  poradie     int NOT NULL UNIQUE,
  koeficient  numeric(4,2) NOT NULL
);

CREATE TABLE bonus_malus (
  zmluva_id  int PRIMARY KEY REFERENCES zmluva,
  trieda     text NOT NULL REFERENCES bonus_malus_trieda,
  platne_od  date NOT NULL
);

CREATE TABLE predpis (
  id          serial PRIMARY KEY,
  zmluva_id   int NOT NULL REFERENCES zmluva,
  obdobie_od  date NOT NULL,
  obdobie_do  date NOT NULL,
  suma        numeric(10,2) NOT NULL,
  splatnost   date NOT NULL,
  UNIQUE (zmluva_id, obdobie_od)
);

CREATE TABLE platba (
  id          serial PRIMARY KEY,
  predpis_id  int NOT NULL REFERENCES predpis,
  datum       date NOT NULL,
  suma        numeric(10,2) NOT NULL,
  sposob      text NOT NULL CHECK (sposob IN ('PREVOD', 'KARTA', 'HOTOVOST', 'INKASO'))
);

CREATE TABLE upomienka (
  id          serial PRIMARY KEY,
  predpis_id  int NOT NULL REFERENCES predpis,
  datum       date NOT NULL,
  stupen      int NOT NULL CHECK (stupen BETWEEN 1 AND 3),
  poplatok    numeric(6,2) NOT NULL,
  UNIQUE (predpis_id, stupen)
);

CREATE TABLE poistna_udalost (
  id                     serial PRIMARY KEY,
  zmluva_id              int NOT NULL REFERENCES zmluva,
  datum_udalosti         date NOT NULL,
  datum_nahlasenia       date NOT NULL,
  typ                    text NOT NULL CHECK (typ IN ('MAJETOK', 'ZDRAVIE', 'KRADEZ', 'ZATOPENIE', 'POZIAR', 'SKLO', 'UMRTIE')),
  stav                   text NOT NULL CHECK (stav IN ('NAHLASENA', 'V_LIKVIDACII', 'ZAMIETNUTA', 'UZAVRETA')),
  odhad_skody            numeric(12,2) NOT NULL,
  vyplatene              numeric(12,2) NOT NULL DEFAULT 0,
  datum_uzavretia        date,
  oneskorene_nahlasenie  boolean NOT NULL DEFAULT false
);

CREATE INDEX ON zmluva (klient_id);
CREATE INDEX ON zmluva (sprostredkovatel_id);
CREATE INDEX ON predpis (zmluva_id);
CREATE INDEX ON platba (predpis_id);
CREATE INDEX ON poistna_udalost (zmluva_id);
