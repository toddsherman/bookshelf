// A few named values in Postgres. Each write must name the version it replaces, so two devices
// can never silently overwrite each other.
export function createStore(query) {
  let ready;
  const prepare = () =>
    (ready ??= query(
      `CREATE TABLE IF NOT EXISTS bookshelf (
        name text PRIMARY KEY, version integer NOT NULL, value text NOT NULL, saved_at timestamptz NOT NULL DEFAULT now())`,
    ).catch((e) => {
      ready = undefined;
      throw e;
    }));
  const cache = new Map();
  return {
    // Values are large and rarely change, so only fetch the ones this server doesn't already hold.
    async read(...names) {
      await prepare();
      const known = names.map((name) => cache.get(name)?.version ?? 0);
      const rows = await query(
        `SELECT b.name, b.version, CASE WHEN b.version = k.version THEN NULL ELSE b.value END AS value
        FROM bookshelf b JOIN unnest($1::text[], $2::int[]) AS k(name, version) ON k.name = b.name`,
        [names, known],
      );
      return names.map((name) => {
        const row = rows.find((r) => r.name === name);
        if (!row) return { version: 0, value: null };
        if (row.value !== null) cache.set(name, { version: row.version, value: row.value });
        return cache.get(name);
      });
    },
    async write(name, value, version) {
      await prepare();
      const rows = await query(
        version
          ? `UPDATE bookshelf SET value = $2, version = version + 1, saved_at = now()
            WHERE name = $1 AND version = $3 RETURNING version`
          : `INSERT INTO bookshelf (name, value, version) VALUES ($1, $2, $3::int + 1)
            ON CONFLICT (name) DO NOTHING RETURNING version`,
        [name, value, version],
      );
      if (rows.length) cache.set(name, { version: rows[0].version, value });
      return rows.length > 0;
    },
  };
}
