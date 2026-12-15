/* ==========================================================================
   Remove provider prices from saved plan names (owner request, 15 Dec 2026)
   --------------------------------------------------------------------------
   SME Plug writes its own price into plan names ("7GB Monthly Plan [Gifting]
   - N3,395.00"). New purchases now save the cleaned name; this cleans the
   purchases already made so receipts never show SME's cost next to Kandy's
   price. Only the display name changes — no amount is touched.
   ========================================================================== */
update public.utility_transactions
   set product_name = btrim(regexp_replace(
         regexp_replace(product_name, '\s*[-–—:@]?\s*(\mNGN|\mN|₦)\s?[0-9][0-9,]*(\.[0-9]+)?', '', 'g'),
         '\s{2,}', ' ', 'g'))
 where product_name ~ '(\mNGN\s?[0-9]|\mN\s?[0-9]|₦)';
