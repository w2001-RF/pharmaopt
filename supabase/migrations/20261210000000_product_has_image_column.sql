-- PharmaOpt — has_image devient une colonne ordinaire, tenue par le serveur
-- ---------------------------------------------------------------------
-- has_image était une colonne calculée (GENERATED ALWAYS). Postgres refuse toute
-- écriture dans une telle colonne : une application restée en cache sur un poste (avant
-- la version « photos ») renvoie la fiche entière, has_image compris, et chaque
-- modification de produit échouait (« column "has_image" can only be updated to DEFAULT »).
-- La colonne garde ses valeurs ; le trigger products_image_thumb_guard la recalcule à
-- chaque écriture de la photo, et ignore la valeur envoyée par le client.

ALTER TABLE public.products ALTER COLUMN has_image DROP EXPRESSION;
ALTER TABLE public.products
  ALTER COLUMN has_image SET DEFAULT false,
  ALTER COLUMN has_image SET NOT NULL;

CREATE OR REPLACE FUNCTION public.products_image_thumb_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.has_image := NEW.image_url IS NOT NULL;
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
CREATE TRIGGER products_image_thumb_guard BEFORE INSERT OR UPDATE OF image_url, image_thumb, has_image ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.products_image_thumb_guard();
