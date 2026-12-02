-- Up Migration

-- 1) A journal entry must balance (sum of debits = sum of credits in base currency).
--    Deferred: checked at COMMIT, so lines can be inserted one by one inside the transaction.
CREATE FUNCTION assert_entry_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  debit_total  numeric;
  credit_total numeric;
BEGIN
  SELECT COALESCE(SUM(base_amount) FILTER (WHERE direction = 'D'), 0),
         COALESCE(SUM(base_amount) FILTER (WHERE direction = 'C'), 0)
    INTO debit_total, credit_total
    FROM journal_lines
   WHERE entry_id = NEW.entry_id;

  IF debit_total <> credit_total THEN
    RAISE EXCEPTION 'journal entry % is unbalanced: debit % <> credit %',
      NEW.entry_id, debit_total, credit_total
      USING ERRCODE = 'check_violation', CONSTRAINT = 'journal_entry_balanced';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER journal_lines_balanced
  AFTER INSERT ON journal_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_entry_balanced();

-- 2) An entry needs at least two lines (an entry without lines would trivially "balance").
CREATE FUNCTION assert_entry_has_lines() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT count(*) FROM journal_lines WHERE entry_id = NEW.id) < 2 THEN
    RAISE EXCEPTION 'journal entry % must have at least two lines', NEW.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'journal_entry_min_lines';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER journal_entries_min_lines
  AFTER INSERT ON journal_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_entry_has_lines();

-- 3) Immutability: posted records can never be changed or removed. Corrections = reversal entries.
CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: ledger records are immutable, post a reversing entry instead',
    TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER journal_entries_immutable
  BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER journal_lines_immutable
  BEFORE UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER journal_entries_no_truncate
  BEFORE TRUNCATE ON journal_entries
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER journal_lines_no_truncate
  BEFORE TRUNCATE ON journal_lines
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- Down Migration
DROP TRIGGER journal_lines_no_truncate ON journal_lines;
DROP TRIGGER journal_entries_no_truncate ON journal_entries;
DROP TRIGGER journal_lines_immutable ON journal_lines;
DROP TRIGGER journal_entries_immutable ON journal_entries;
DROP TRIGGER journal_entries_min_lines ON journal_entries;
DROP TRIGGER journal_lines_balanced ON journal_lines;
DROP FUNCTION forbid_mutation();
DROP FUNCTION assert_entry_has_lines();
DROP FUNCTION assert_entry_balanced();
