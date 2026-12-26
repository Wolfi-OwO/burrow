/** The shape of every id the API hands out. Used to drop a stale address like ?c=31 from before ids were UUIDs. */
export const isId = (value: string | null | undefined): value is string =>
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
