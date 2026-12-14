ALTER TABLE nps_responses ADD COLUMN reason text
  CHECK (reason IN ('clarity','practice','pace','difficulty','materials','organization'));
