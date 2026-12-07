-- =====================================================================
-- PharmaOpt — caisse (POS) : clients, factures, paiements, droits par pharmacie
-- ---------------------------------------------------------------------
-- Décisions (docs/architecture.md, « Caisse ») :
--   * fichier clients nominatif (nom, téléphone, adresse, ICE) — aucune donnée médicale ;
--   * droits réglés par le titulaire dans pos_settings (vendre / remise / annuler) ;
--   * une vente ne décrémente le stock QUE s'il est connu ; stock connu insuffisant = refus ;
--   * factures, lignes et paiements ne s'écrivent que par les fonctions ci-dessous
--     (contrôles côté serveur, mouvement de stock et audit dans la même transaction).
-- =====================================================================

-- ---------- Réglages de caisse (un par pharmacie) ----------
CREATE TABLE IF NOT EXISTS public.pos_settings (
  organization_id UUID PRIMARY KEY DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  sell_roles TEXT[] NOT NULL DEFAULT ARRAY['owner','manager','cashier'],
  discount_roles TEXT[] NOT NULL DEFAULT ARRAY['owner','manager'],
  cancel_roles TEXT[] NOT NULL DEFAULT ARRAY['owner','manager'],
  max_discount_percent INTEGER NOT NULL DEFAULT 10 CHECK (max_discount_percent BETWEEN 0 AND 100),
  receipt_header TEXT,
  receipt_footer TEXT,
  updated_by UUID REFERENCES public.profiles(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (sell_roles <@ ARRAY['owner','manager','cashier','stock_manager','accountant','viewer']),
  CHECK (discount_roles <@ ARRAY['owner','manager','cashier','stock_manager','accountant','viewer']),
  CHECK (cancel_roles <@ ARRAY['owner','manager','cashier','stock_manager','accountant','viewer'])
);

-- Le titulaire a toujours tous les droits ; sinon le rôle doit figurer dans les réglages
-- (réglages par défaut si la pharmacie n'en a pas enregistré).
CREATE OR REPLACE FUNCTION public.pos_can(target_organization_id UUID, action TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  member_role TEXT;
  allowed TEXT[];
BEGIN
  SELECT m.role INTO member_role
  FROM public.organization_members m
  JOIN public.profiles p ON p.id = m.user_id AND p.active
  WHERE m.user_id = auth.uid() AND m.organization_id = target_organization_id AND m.status = 'active';
  IF member_role IS NULL THEN RETURN false; END IF;
  IF member_role = 'owner' THEN RETURN true; END IF;
  SELECT CASE action
           WHEN 'sell' THEN s.sell_roles
           WHEN 'discount' THEN s.discount_roles
           WHEN 'cancel' THEN s.cancel_roles
         END
    INTO allowed
  FROM public.pos_settings s WHERE s.organization_id = target_organization_id;
  IF NOT FOUND THEN
    allowed := CASE action
                 WHEN 'sell' THEN ARRAY['owner','manager','cashier']
                 ELSE ARRAY['owner','manager']
               END;
  END IF;
  RETURN member_role = ANY (COALESCE(allowed, ARRAY[]::TEXT[]));
END;
$$;

-- ---------- Clients ----------
CREATE TABLE IF NOT EXISTS public.clients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  phone TEXT,
  email TEXT,
  address TEXT,
  ice TEXT,                    -- identifiant commun de l'entreprise (client professionnel)
  notes TEXT,                  -- jamais de donnée médicale
  discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clients_org_name_idx ON public.clients(organization_id, name);
DROP TRIGGER IF EXISTS clients_updated_at ON public.clients;
CREATE TRIGGER clients_updated_at BEFORE UPDATE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------- Factures ----------
CREATE TABLE IF NOT EXISTS public.invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  invoice_number TEXT NOT NULL,
  agent_id UUID REFERENCES public.profiles(id),
  client_id UUID REFERENCES public.clients(id) ON DELETE SET NULL,
  customer_name TEXT,
  subtotal_amount NUMERIC(12,2) NOT NULL CHECK (subtotal_amount >= 0),
  discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  total_amount NUMERIC(12,2) NOT NULL CHECK (total_amount >= 0),
  paid_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash','card','cheque','transfer','credit')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','cancelled')),
  notes TEXT,
  cancelled_at TIMESTAMPTZ,
  cancelled_by UUID REFERENCES public.profiles(id),
  cancel_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, invoice_number),
  CHECK (status <> 'cancelled' OR (cancel_reason IS NOT NULL AND length(btrim(cancel_reason)) > 0))
);
CREATE INDEX IF NOT EXISTS invoices_org_created_idx ON public.invoices(organization_id, created_at);
CREATE INDEX IF NOT EXISTS invoices_client_idx ON public.invoices(client_id);

CREATE TABLE IF NOT EXISTS public.invoice_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  product_barcode TEXT,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  total_price NUMERIC(12,2) NOT NULL CHECK (total_price >= 0),
  returned_quantity INTEGER NOT NULL DEFAULT 0 CHECK (returned_quantity >= 0),
  stock_tracked BOOLEAN NOT NULL DEFAULT false   -- le stock était connu et a été décrémenté
);
CREATE INDEX IF NOT EXISTS invoice_items_invoice_idx ON public.invoice_items(invoice_id);

CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  recorded_by UUID REFERENCES public.profiles(id),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL DEFAULT 'cash' CHECK (method IN ('cash','card','cheque','transfer','credit')),
  payment_reference TEXT,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_invoice_idx ON public.payments(invoice_id);

-- ---------- Enregistrer une vente (atomique) ----------
CREATE OR REPLACE FUNCTION public.create_invoice_transaction(
  p_invoice_number TEXT,
  p_client_id UUID,
  p_customer_name TEXT,
  p_lines JSONB,
  p_discount_amount NUMERIC DEFAULT 0,
  p_payment_amount NUMERIC DEFAULT 0,
  p_payment_method TEXT DEFAULT 'cash',
  p_payment_reference TEXT DEFAULT NULL
) RETURNS public.invoices
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  org UUID := public.current_user_organization_id();
  settings public.pos_settings;
  member_role TEXT;
  client public.clients;
  inv public.invoices;
  line JSONB;
  prod public.products;
  qty INTEGER;
  price NUMERIC(12,2);
  subtotal NUMERIC(12,2) := 0;
  discount NUMERIC(12,2) := COALESCE(p_discount_amount, 0);
  total NUMERIC(12,2);
  paid NUMERIC(12,2) := COALESCE(p_payment_amount, 0);
  number TEXT := NULLIF(btrim(COALESCE(p_invoice_number, '')), '');
BEGIN
  IF org IS NULL OR NOT public.pos_can(org, 'sell') THEN
    RAISE EXCEPTION 'pos_forbidden: vente non autorisée pour ce rôle' USING ERRCODE = '42501';
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'pos_empty: facture vide';
  END IF;
  IF p_client_id IS NOT NULL THEN
    SELECT * INTO client FROM public.clients WHERE id = p_client_id AND organization_id = org;
    IF NOT FOUND THEN RAISE EXCEPTION 'pos_client: client introuvable'; END IF;
  END IF;

  INSERT INTO public.invoices (organization_id, invoice_number, agent_id, client_id, customer_name,
                               subtotal_amount, discount_amount, total_amount, paid_amount, payment_method, status)
  VALUES (org, COALESCE(number, 'F-' || to_char(now() AT TIME ZONE 'Africa/Casablanca', 'YYYYMMDD-HH24MISS-MS')),
          auth.uid(), p_client_id, NULLIF(btrim(COALESCE(p_customer_name, '')), ''),
          0, 0, 0, 0, COALESCE(p_payment_method, 'cash'), 'pending')
  RETURNING * INTO inv;

  FOR line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    qty := (line->>'quantity')::INTEGER;
    IF qty IS NULL OR qty <= 0 THEN RAISE EXCEPTION 'pos_quantity: quantité invalide'; END IF;
    SELECT * INTO prod FROM public.products
     WHERE id = (line->>'product_id')::UUID AND organization_id = org AND active
     FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'pos_product: produit introuvable ou inactif'; END IF;
    -- Prix de la fiche, remise client éventuelle ; le prix n'est jamais fixé par le poste.
    price := round(prod.price * (1 - COALESCE(client.discount_percent, 0) / 100), 2);
    subtotal := subtotal + price * qty;
    IF prod.stock IS NOT NULL THEN
      IF prod.stock < qty THEN
        RAISE EXCEPTION 'pos_stock: stock insuffisant pour % (% disponible(s), % demandé(s))', prod.name, prod.stock, qty;
      END IF;
      UPDATE public.products SET stock = stock - qty WHERE id = prod.id;
      INSERT INTO public.stock_movements (organization_id, product_id, type, quantity, reason, source_type, source_id, created_by)
      VALUES (org, prod.id, 'sortie', -qty, 'vente', 'invoice', inv.id, auth.uid());
    END IF;
    INSERT INTO public.invoice_items (organization_id, invoice_id, product_id, product_name, product_barcode,
                                      quantity, unit_price, total_price, stock_tracked)
    VALUES (org, inv.id, prod.id, prod.name, prod.barcode, qty, price, price * qty, prod.stock IS NOT NULL);
  END LOOP;

  IF discount < 0 OR discount > subtotal THEN RAISE EXCEPTION 'pos_discount: remise invalide'; END IF;
  IF discount > 0 THEN
    IF NOT public.pos_can(org, 'discount') THEN
      RAISE EXCEPTION 'pos_discount_forbidden: remise non autorisée pour ce rôle' USING ERRCODE = '42501';
    END IF;
    SELECT m.role INTO member_role FROM public.organization_members m
     WHERE m.user_id = auth.uid() AND m.organization_id = org AND m.status = 'active';
    SELECT * INTO settings FROM public.pos_settings WHERE organization_id = org;
    IF member_role <> 'owner' AND subtotal > 0
       AND discount * 100 / subtotal > COALESCE(settings.max_discount_percent, 10) THEN
      RAISE EXCEPTION 'pos_discount_ceiling: remise au-delà du plafond de la pharmacie';
    END IF;
  END IF;

  total := subtotal - discount;
  IF paid < 0 THEN RAISE EXCEPTION 'pos_payment: montant payé invalide'; END IF;
  IF p_client_id IS NULL AND paid < total THEN
    RAISE EXCEPTION 'pos_payment: un client de passage règle la totalité';
  END IF;
  paid := LEAST(paid, total);  -- la monnaie rendue n'est pas un encaissement

  UPDATE public.invoices
     SET subtotal_amount = subtotal, discount_amount = discount, total_amount = total,
         paid_amount = paid, status = CASE WHEN paid >= total THEN 'paid' ELSE 'pending' END
   WHERE id = inv.id
  RETURNING * INTO inv;

  IF paid > 0 THEN
    INSERT INTO public.payments (organization_id, invoice_id, recorded_by, amount, method, payment_reference)
    VALUES (org, inv.id, auth.uid(), paid, COALESCE(p_payment_method, 'cash'), p_payment_reference);
  END IF;

  INSERT INTO public.audit_log (organization_id, entity, entity_id, action, new_values, performed_by)
  VALUES (org, 'invoice', inv.id::TEXT, 'create',
          jsonb_build_object('invoice_number', inv.invoice_number, 'total_amount', inv.total_amount,
                             'discount_amount', inv.discount_amount, 'status', inv.status)::TEXT,
          auth.uid());
  RETURN inv;
END;
$$;

-- ---------- Encaisser un reste dû ----------
CREATE OR REPLACE FUNCTION public.add_invoice_payment(
  p_invoice_id UUID, p_amount NUMERIC, p_method TEXT DEFAULT 'cash', p_reference TEXT DEFAULT NULL
) RETURNS public.invoices
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  inv public.invoices;
  amount NUMERIC(12,2);
BEGIN
  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND OR NOT public.pos_can(inv.organization_id, 'sell') THEN
    RAISE EXCEPTION 'pos_forbidden: encaissement non autorisé' USING ERRCODE = '42501';
  END IF;
  IF inv.status = 'cancelled' THEN RAISE EXCEPTION 'pos_cancelled: facture annulée'; END IF;
  amount := LEAST(COALESCE(p_amount, 0), inv.total_amount - inv.paid_amount);
  IF amount <= 0 THEN RAISE EXCEPTION 'pos_payment: rien à encaisser'; END IF;
  INSERT INTO public.payments (organization_id, invoice_id, recorded_by, amount, method, payment_reference)
  VALUES (inv.organization_id, inv.id, auth.uid(), amount, COALESCE(p_method, 'cash'), p_reference);
  UPDATE public.invoices
     SET paid_amount = paid_amount + amount,
         status = CASE WHEN paid_amount + amount >= total_amount THEN 'paid' ELSE 'pending' END
   WHERE id = inv.id
  RETURNING * INTO inv;
  INSERT INTO public.audit_log (organization_id, entity, entity_id, action, new_values, performed_by)
  VALUES (inv.organization_id, 'invoice', inv.id::TEXT, 'payment',
          jsonb_build_object('amount', amount, 'method', p_method)::TEXT, auth.uid());
  RETURN inv;
END;
$$;

-- ---------- Annuler une facture (motif obligatoire, stock rendu s'il avait été décrémenté) ----------
CREATE OR REPLACE FUNCTION public.cancel_invoice(p_invoice_id UUID, p_reason TEXT)
RETURNS public.invoices
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  inv public.invoices;
  item public.invoice_items;
  back INTEGER;
BEGIN
  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND OR NOT public.pos_can(inv.organization_id, 'cancel') THEN
    RAISE EXCEPTION 'pos_forbidden: annulation non autorisée pour ce rôle' USING ERRCODE = '42501';
  END IF;
  IF inv.status = 'cancelled' THEN RAISE EXCEPTION 'pos_cancelled: facture déjà annulée'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) = 0 THEN RAISE EXCEPTION 'pos_reason: motif obligatoire'; END IF;

  FOR item IN SELECT * FROM public.invoice_items WHERE invoice_id = inv.id AND stock_tracked LOOP
    back := item.quantity - item.returned_quantity;
    IF back > 0 AND item.product_id IS NOT NULL THEN
      UPDATE public.products SET stock = stock + back WHERE id = item.product_id AND stock IS NOT NULL;
      IF FOUND THEN
        INSERT INTO public.stock_movements (organization_id, product_id, type, quantity, reason, source_type, source_id, created_by)
        VALUES (inv.organization_id, item.product_id, 'retour', back, 'annulation de facture', 'invoice', inv.id, auth.uid());
      END IF;
    END IF;
  END LOOP;

  UPDATE public.invoices
     SET status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = btrim(p_reason)
   WHERE id = inv.id
  RETURNING * INTO inv;
  INSERT INTO public.audit_log (organization_id, entity, entity_id, action, reason, performed_by)
  VALUES (inv.organization_id, 'invoice', inv.id::TEXT, 'cancel', btrim(p_reason), auth.uid());
  RETURN inv;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_can(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_invoice_transaction(TEXT, UUID, TEXT, JSONB, NUMERIC, NUMERIC, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.add_invoice_payment(UUID, NUMERIC, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cancel_invoice(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_can(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_invoice_transaction(TEXT, UUID, TEXT, JSONB, NUMERIC, NUMERIC, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.add_invoice_payment(UUID, NUMERIC, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_invoice(UUID, TEXT) TO authenticated;

-- ---------- RLS ----------
ALTER TABLE public.pos_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoice_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members read pos settings" ON public.pos_settings;
CREATE POLICY "Members read pos settings" ON public.pos_settings
  FOR SELECT USING (public.has_org_role(organization_id));
DROP POLICY IF EXISTS "Owners create pos settings" ON public.pos_settings;
CREATE POLICY "Owners create pos settings" ON public.pos_settings
  FOR INSERT WITH CHECK (public.has_org_role(organization_id, ARRAY['owner']));
DROP POLICY IF EXISTS "Owners update pos settings" ON public.pos_settings;
CREATE POLICY "Owners update pos settings" ON public.pos_settings
  FOR UPDATE USING (public.has_org_role(organization_id, ARRAY['owner']))
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner']));

DROP POLICY IF EXISTS "Members read clients" ON public.clients;
CREATE POLICY "Members read clients" ON public.clients
  FOR SELECT USING (public.has_org_role(organization_id));
DROP POLICY IF EXISTS "Sellers create clients" ON public.clients;
CREATE POLICY "Sellers create clients" ON public.clients
  FOR INSERT WITH CHECK (public.pos_can(organization_id, 'sell'));
DROP POLICY IF EXISTS "Sellers update clients" ON public.clients;
CREATE POLICY "Sellers update clients" ON public.clients
  FOR UPDATE USING (public.pos_can(organization_id, 'sell'))
  WITH CHECK (public.pos_can(organization_id, 'sell'));
DROP POLICY IF EXISTS "Managers delete clients" ON public.clients;
CREATE POLICY "Managers delete clients" ON public.clients
  FOR DELETE USING (public.has_org_role(organization_id, ARRAY['owner','manager']));

-- Factures, lignes, paiements : lecture par les membres, écriture par les fonctions seulement.
DROP POLICY IF EXISTS "Members read invoices" ON public.invoices;
CREATE POLICY "Members read invoices" ON public.invoices
  FOR SELECT USING (public.has_org_role(organization_id));
DROP POLICY IF EXISTS "Members read invoice items" ON public.invoice_items;
CREATE POLICY "Members read invoice items" ON public.invoice_items
  FOR SELECT USING (public.has_org_role(organization_id));
DROP POLICY IF EXISTS "Members read payments" ON public.payments;
CREATE POLICY "Members read payments" ON public.payments
  FOR SELECT USING (public.has_org_role(organization_id));

-- ---------- Enregistrer les réglages (titulaire uniquement, par la RLS) ----------
CREATE OR REPLACE FUNCTION public.save_pos_settings(
  p_sell_roles TEXT[], p_discount_roles TEXT[], p_cancel_roles TEXT[],
  p_max_discount_percent INTEGER, p_receipt_header TEXT DEFAULT NULL, p_receipt_footer TEXT DEFAULT NULL
) RETURNS public.pos_settings
LANGUAGE sql SECURITY INVOKER SET search_path = public AS $$
  INSERT INTO public.pos_settings (organization_id, sell_roles, discount_roles, cancel_roles,
                                   max_discount_percent, receipt_header, receipt_footer, updated_by, updated_at)
  VALUES (public.current_user_organization_id(), p_sell_roles, p_discount_roles, p_cancel_roles,
          p_max_discount_percent, p_receipt_header, p_receipt_footer, auth.uid(), now())
  ON CONFLICT (organization_id) DO UPDATE
    SET sell_roles = EXCLUDED.sell_roles, discount_roles = EXCLUDED.discount_roles,
        cancel_roles = EXCLUDED.cancel_roles, max_discount_percent = EXCLUDED.max_discount_percent,
        receipt_header = EXCLUDED.receipt_header, receipt_footer = EXCLUDED.receipt_footer,
        updated_by = EXCLUDED.updated_by, updated_at = now()
  RETURNING *;
$$;
REVOKE ALL ON FUNCTION public.save_pos_settings(TEXT[], TEXT[], TEXT[], INTEGER, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_pos_settings(TEXT[], TEXT[], TEXT[], INTEGER, TEXT, TEXT) TO authenticated;
