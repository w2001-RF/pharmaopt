-- PharmaOpt — fiche réglementaire du produit
-- ---------------------------------------------------------------------
-- Champs facultatifs, vides tant qu'une source autorisée ou le pharmacien ne les remplit pas.
-- Le distributeur / fabricant reste dans `laboratory`, la classe thérapeutique dans
-- `therapeutic_class`, le PPV et le prix hospitalier dans `ppv_cents` / `hospital_price_cents`.

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS composition TEXT,
  ADD COLUMN IF NOT EXISTS atc_code TEXT
    CHECK (atc_code IS NULL OR atc_code ~ '^[A-Z]([0-9]{2}([A-Z]([A-Z]([0-9]{2})?)?)?)?$'),
  ADD COLUMN IF NOT EXISTS market_status TEXT
    CHECK (market_status IS NULL OR market_status IN ('marketed', 'not_marketed', 'withdrawn')),
  ADD COLUMN IF NOT EXISTS tableau TEXT
    CHECK (tableau IS NULL OR tableau IN ('A', 'B', 'C')),
  ADD COLUMN IF NOT EXISTS product_nature TEXT,
  ADD COLUMN IF NOT EXISTS is_reimbursable BOOLEAN,  -- NULL = non renseigné
  ADD COLUMN IF NOT EXISTS notice_url TEXT
    CHECK (notice_url IS NULL OR notice_url ~ '^https?://');

CREATE INDEX IF NOT EXISTS products_org_atc_idx ON public.products (organization_id, atc_code);

-- Le référentiel CNOPS donne le taux : 0 % = non remboursé. Taux absent = inconnu.
UPDATE public.products
   SET is_reimbursable = reimbursement_rate > 0
 WHERE is_reimbursable IS NULL AND reimbursement_rate IS NOT NULL;
