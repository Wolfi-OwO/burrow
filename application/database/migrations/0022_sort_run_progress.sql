-- With more than one API replica, the progress of a "Sort now" run cannot live in the memory of the replica that
-- runs it: the status request may land on another one. The count is written down here, next to the run itself.
ALTER TABLE scheduler_state ADD COLUMN run_done integer NOT NULL DEFAULT 0;
