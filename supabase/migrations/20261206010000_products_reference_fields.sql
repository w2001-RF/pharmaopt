-- PharmaOpt — champs du référentiel officiel des médicaments (CNOPS 2014, data.gov.ma)
-- ---------------------------------------------------------------------
-- * reimbursement_rate : taux de remboursement AMO, en %, NULL = non renseigné.
-- * is_generic         : princeps ou générique, NULL = non renseigné.
-- * stock devient NULLable : NULL = inconnu (référence importée, jamais inventoriée).
--   Ne jamais inventer un zéro.

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS reimbursement_rate INTEGER
    CHECK (reimbursement_rate IS NULL OR reimbursement_rate BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS is_generic BOOLEAN;

ALTER TABLE public.products ALTER COLUMN stock DROP NOT NULL;

