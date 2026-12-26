-- Pairs found before the pixel check could join different pictures (five different digits in big black type were
-- offered as copies). Forget them all and compare every picture again; the background job stores only verified pairs.
DELETE FROM duplicate_pairs;
UPDATE files SET dup_checked_at = NULL WHERE embedding IS NOT NULL;
