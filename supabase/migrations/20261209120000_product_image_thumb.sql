-- PharmaOpt — miniature de la photo produit
-- ---------------------------------------------------------------------
-- La liste des produits ne charge plus la photo complète (image_url : data URL de
-- ~100 Ko, lue pour chaque produit à chaque ouverture). Elle lit image_thumb (miniature
-- de quelques Ko) et has_image ; la photo complète n'est lue qu'à l'ouverture de la loupe.

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS image_thumb TEXT
    CHECK (image_thumb IS NULL OR length(image_thumb) <= 40000),
  ADD COLUMN IF NOT EXISTS has_image BOOLEAN GENERATED ALWAYS AS (image_url IS NOT NULL) STORED;

-- Une miniature ne survit pas à sa photo : photo retirée ou remplacée sans nouvelle
-- miniature (ex. fiche Open Food Facts validée) → miniature effacée. Une photo en ligne
-- (https) sert elle-même de miniature : l'application en demande la petite taille.
CREATE OR REPLACE FUNCTION public.products_image_thumb_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.image_url IS NULL THEN
    NEW.image_thumb := NULL;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.image_url IS DISTINCT FROM OLD.image_url
     AND NEW.image_thumb IS NOT DISTINCT FROM OLD.image_thumb THEN
    NEW.image_thumb := NULL;
  END IF;
  IF NEW.image_thumb IS NULL AND NEW.image_url ~ '^https?://' AND length(NEW.image_url) <= 2000 THEN
    NEW.image_thumb := NEW.image_url;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS products_image_thumb_guard ON public.products;
CREATE TRIGGER products_image_thumb_guard BEFORE INSERT OR UPDATE OF image_url, image_thumb ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.products_image_thumb_guard();

-- Photos en ligne déjà enregistrées : elles deviennent leur propre miniature.
UPDATE public.products
   SET image_thumb = image_url
 WHERE image_thumb IS NULL AND image_url ~ '^https?://' AND length(image_url) <= 2000;
