-- Closes a gap found while auditing the storefront: storefront_orders'
-- own INSERT policy (059_storefront.sql) only checks that the target
-- storefront exists and is enabled -- it never validates the submitted
-- items/total against that storefront's real catalog. This insert has no
-- auth.uid() at all by design (a public, no-login order form), and the
-- anon key used to reach it is public by design too, so nothing before
-- this stopped a crafted request from submitting any price for any item
-- id, real or made up. That payload would then land as-is in the
-- business's Online Orders inbox, and OnlineOrdersScreen's "Mark
-- Fulfilled" action (src/screens/OnlineOrdersScreen.tsx) records a real
-- income Transaction using order.total directly -- the only thing
-- standing between a fabricated total and a real financial record was an
-- owner happening to notice the mismatch before confirming.
--
-- Fix: the same principle a real checkout never violates -- never trust a
-- client-supplied price -- applied here via a BEFORE INSERT trigger that
-- re-derives every item's price (and the order's total) from
-- storefront_settings.catalog, the one place a price is actually set by
-- the business owner. An item id that isn't on the published catalog
-- rejects the insert outright rather than guessing; a price on a known
-- item is silently corrected to the real one rather than erroring, so an
-- honest customer whose browser cached a slightly stale catalog still
-- gets to place their order -- just at the real, current price, which is
-- the only version of events that should ever reach Online Orders.
--
-- SECURITY DEFINER so the lookup into storefront_settings doesn't depend
-- on the inserting (anon) role's own RLS visibility, same pattern
-- is_active_team_admin() already uses in
-- 024_fix_team_members_rls_recursion.sql.
--
-- Idempotent: drops and recreates the function/trigger by fixed name,
-- safe to re-run.

CREATE OR REPLACE FUNCTION storefront_orders_validate_items()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    catalog JSONB;
    corrected_items JSONB := '[]'::jsonb;
    item JSONB;
    catalog_item JSONB;
    real_price NUMERIC;
    qty NUMERIC;
    computed_total NUMERIC := 0;
BEGIN
    IF NEW.items IS NULL OR jsonb_array_length(NEW.items) = 0 THEN
        RAISE EXCEPTION 'Order must contain at least one item';
    END IF;

    SELECT ss.catalog INTO catalog
    FROM storefront_settings ss
    WHERE ss.owner_user_id = NEW.owner_user_id;

    IF catalog IS NULL THEN
        RAISE EXCEPTION 'Storefront has no published catalog';
    END IF;

    FOR item IN SELECT * FROM jsonb_array_elements(NEW.items)
    LOOP
        SELECT c INTO catalog_item
        FROM jsonb_array_elements(catalog) AS c
        WHERE c->>'id' = item->>'id'
        LIMIT 1;

        IF catalog_item IS NULL THEN
            RAISE EXCEPTION 'Order contains an item that is not on the published catalog: %', item->>'id';
        END IF;

        qty := NULLIF(item->>'quantity', '')::numeric;
        IF qty IS NULL OR qty <= 0 THEN
            RAISE EXCEPTION 'Order item quantity must be a positive number';
        END IF;

        -- name/kind come from the catalog too, not the submitted item --
        -- neither carries financial risk the way price does, but there is
        -- no reason to trust a client-composed label over the real one
        -- either.
        real_price := (catalog_item->>'price')::numeric;
        corrected_items := corrected_items || jsonb_build_object(
            'id', catalog_item->>'id',
            'kind', catalog_item->>'kind',
            'name', catalog_item->>'name',
            'price', real_price,
            'quantity', qty
        );
        computed_total := computed_total + real_price * qty;
    END LOOP;

    NEW.items := corrected_items;
    NEW.total := computed_total;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS storefront_orders_validate_items_trigger ON storefront_orders;

CREATE TRIGGER storefront_orders_validate_items_trigger
    BEFORE INSERT ON storefront_orders
    FOR EACH ROW
    EXECUTE FUNCTION storefront_orders_validate_items();
