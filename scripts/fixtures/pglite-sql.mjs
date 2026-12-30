// Lazy queries match both SQL adapters. Constructing a statement must not
// execute it outside the transaction that will eventually consume it.
export function makeSql(db) {
  const sql = (first, ...rest) => {
    const raw = typeof first === 'string';
    const text = raw ? first : first.reduce((s, part, i) => s + (i ? '$' + i : '') + part, '');
    const values = raw && Array.isArray(rest[0]) ? rest[0] : rest;
    const run = async conn => (await conn.query(text, values)).rows;
    return { run, then: (ok, fail) => run(db).then(ok, fail), catch: fail => run(db).catch(fail) };
  };
  sql.transaction = statements => db.transaction(async tx => {
    const results = [];
    for (const statement of statements) results.push(await statement.run(tx));
    return results;
  });
  return sql;
}
