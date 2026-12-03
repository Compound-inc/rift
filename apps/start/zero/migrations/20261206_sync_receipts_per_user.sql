-- Rift sync mutation receipts are de-duplicated per user.
--
-- The mutation id is chosen by the client. Keyed by id alone, a user who
-- reused another user's id would hit that user's receipt: their mutation was
-- silently skipped. Keyed by (user_id, id), ids only need to be unique per
-- user, and a replay only ever finds the caller's own receipt.

ALTER TABLE sync_mutation_results DROP CONSTRAINT IF EXISTS sync_mutation_results_pkey;
ALTER TABLE sync_mutation_results ADD PRIMARY KEY (user_id, id);
